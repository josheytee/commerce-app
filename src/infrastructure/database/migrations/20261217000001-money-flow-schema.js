'use strict';

/**
 * Money-flow schema reconciliation.
 *
 * The order/payment code writes to tables that no migration created, and
 * uses enum values the database rejects, so payment confirmation rolled
 * back. Every statement here is idempotent (IF NOT EXISTS / guarded DO
 * blocks) because staging and local databases were partly built by hand
 * and their exact shape is not known.
 *
 * 1. Create order_status_history, shipments, shipment_events, refunds.
 * 2. Create payment_events: a log of every provider webhook/verification,
 *    unique per (provider, provider_event_id), for idempotency and
 *    reconciliation.
 * 3. inventory_reservations: allow the 'committed' and 'expired' statuses
 *    the code uses; let reservations exist without a cart item (direct
 *    checkout); relax the unmapped "_store_id" column if present.
 * 4. service_bookings: allow the 'held' status the code uses.
 * 5. Default currency NGN on checkout_sessions and orders.
 * 6. cart_items: the columns checkout reads (variant_id, item_type,
 *    inventory_reservation_id, service_booking_id). The create migration
 *    named the variant column product_variant_id and had none of the
 *    others. Existing cart items are linked to their held reservation.
 */

/** Add enum labels to whatever enum type a column uses, if it is an enum. */
const addEnumValues = (table, column, values) => `
  DO $$
  DECLARE t text;
  BEGIN
    SELECT c.udt_name INTO t
      FROM information_schema.columns c
      JOIN pg_type pt ON pt.typname = c.udt_name AND pt.typtype = 'e'
     WHERE c.table_schema = 'public' AND c.table_name = '${table}' AND c.column_name = '${column}';
    IF t IS NOT NULL THEN
      ${values
        .map((v) => `EXECUTE format('ALTER TYPE %I ADD VALUE IF NOT EXISTS %L', t, '${v}');`)
        .join('\n      ')}
    END IF;
  END $$;`;

/** Drop NOT NULL on a column if the column exists. */
const dropNotNull = (table, column) => `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}') THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I DROP NOT NULL', '${table}', '${column}');
    END IF;
  END $$;`;

/** Set a column default if the column exists. */
const setDefault = (table, column, value) => `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}') THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I SET DEFAULT %L', '${table}', '${column}', '${value}');
    END IF;
  END $$;`;

const createEnum = (name, values) => `
  DO $$ BEGIN
    CREATE TYPE "${name}" AS ENUM (${values.map((v) => `'${v}'`).join(', ')});
  EXCEPTION WHEN duplicate_object THEN null; END $$;`;

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    // ---------------- 1. Missing order tables ----------------
    await q(`
      CREATE TABLE IF NOT EXISTS order_status_history (
        id          SERIAL PRIMARY KEY,
        order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        status      VARCHAR(30) NOT NULL,
        notes       TEXT,
        actor_type  VARCHAR(20),
        actor_id    INTEGER,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS osh_order_created_idx ON order_status_history (order_id, created_at);
    `);

    await q(createEnum('enum_shipments_status', [
      'pending', 'label_created', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'cancelled',
    ]));
    // A shipments table made before this migration may lack 'cancelled'.
    await q(addEnumValues('shipments', 'status', ['cancelled']));
    await q(`
      CREATE TABLE IF NOT EXISTS shipments (
        id                 SERIAL PRIMARY KEY,
        order_id           INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        carrier            VARCHAR(100),
        tracking_number    VARCHAR(100),
        tracking_url       TEXT,
        status             "enum_shipments_status" NOT NULL DEFAULT 'pending',
        estimated_delivery TIMESTAMPTZ,
        actual_delivery    TIMESTAMPTZ,
        weight_g           NUMERIC(10,2),
        dimensions_cm      JSONB,
        created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS shipments_order_idx ON shipments (order_id);
      CREATE INDEX IF NOT EXISTS shipments_tracking_idx ON shipments (tracking_number);
      CREATE INDEX IF NOT EXISTS shipments_status_idx ON shipments (status);
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS shipment_events (
        id           SERIAL PRIMARY KEY,
        shipment_id  INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
        status       VARCHAR(50),
        location     VARCHAR(255),
        description  TEXT,
        raw_payload  JSONB,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS se_shipment_created_idx ON shipment_events (shipment_id, created_at);
    `);

    await q(createEnum('enum_refunds_status', ['pending', 'processing', 'completed', 'failed']));
    await q(`
      CREATE TABLE IF NOT EXISTS refunds (
        id              SERIAL PRIMARY KEY,
        order_id        INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
        amount          NUMERIC(12,2) CHECK (amount > 0),
        reason          VARCHAR(50),
        notes           TEXT,
        transaction_id  VARCHAR(100),
        status          "enum_refunds_status" NOT NULL DEFAULT 'pending',
        metadata        JSONB,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS refunds_order_idx ON refunds (order_id);
      CREATE INDEX IF NOT EXISTS refunds_status_idx ON refunds (status);
    `);

    // ---------------- 2. Payment event log ----------------
    await q(`
      CREATE TABLE IF NOT EXISTS payment_events (
        id                  SERIAL PRIMARY KEY,
        provider            VARCHAR(30) NOT NULL,
        source              VARCHAR(20) NOT NULL,
        provider_event_id   VARCHAR(120) NOT NULL,
        tx_ref              VARCHAR(120),
        transaction_id      VARCHAR(120),
        checkout_session_id INTEGER REFERENCES checkout_sessions(id) ON DELETE SET NULL,
        status              VARCHAR(30) NOT NULL,
        amount              NUMERIC(12,2),
        currency            VARCHAR(3),
        outcome             VARCHAR(40),
        error               TEXT,
        payload             JSONB,
        processed_at        TIMESTAMPTZ,
        created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT payment_events_provider_event_unique UNIQUE (provider, provider_event_id)
      );
      CREATE INDEX IF NOT EXISTS payment_events_tx_ref_idx ON payment_events (tx_ref);
      CREATE INDEX IF NOT EXISTS payment_events_session_idx ON payment_events (checkout_session_id);
    `);

    // ---------------- 3. Inventory reservations ----------------
    await q(addEnumValues('inventory_reservations', 'status', ['held', 'committed', 'released', 'expired']));
    await q(dropNotNull('inventory_reservations', 'cart_item_id'));
    await q(dropNotNull('inventory_reservations', '_store_id'));

    // ---------------- 4. Service bookings ----------------
    await q(addEnumValues('service_bookings', 'status', ['held', 'in_progress', 'no_show']));

    // ---------------- 5. Currency ----------------
    await q(setDefault('checkout_sessions', 'currency', 'NGN'));
    await q(setDefault('orders', 'currency', 'NGN'));

    // ---------------- 6. Cart items ----------------
    await q(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'cart_items' AND column_name = 'product_variant_id')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'cart_items' AND column_name = 'variant_id') THEN
          ALTER TABLE cart_items RENAME COLUMN product_variant_id TO variant_id;
        END IF;
      END $$;
      ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS item_type VARCHAR(20);
      ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS inventory_reservation_id INTEGER;
      ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS service_booking_id INTEGER;

      UPDATE cart_items SET item_type = 'physical'
       WHERE item_type IS NULL AND service_booking_id IS NULL;

    `);
    // Older databases link reservations to cart items; fresh ones don't
    // have that column until a later migration.
    await q(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'inventory_reservations' AND column_name = 'cart_item_id') THEN
          UPDATE cart_items ci SET inventory_reservation_id = r.id
            FROM inventory_reservations r
           WHERE ci.inventory_reservation_id IS NULL
             AND r.cart_item_id = ci.id
             AND r.status::text = 'held';
        END IF;
      END $$;
    `);
  },

  async down(queryInterface) {
    // Only payment_events is guaranteed to be ours. The order tables may
    // have existed before this migration (created by hand), and enum
    // values cannot be removed safely, so they are left in place.
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS payment_events;');
  },
};
