'use strict';

/**
 * Bring the schema in line with the models.
 *
 * The app's tests build their schema from the models (sequelize.sync), and
 * older databases had columns added by hand, so a database built only from
 * migrations was missing tables and columns the code uses (variant_stores,
 * product_variants.store_id/vendor_id, service_bookings.booking_date, ...),
 * and required columns the code never sets.
 *
 * Every statement is idempotent and safe on existing databases:
 * - columns are added nullable, backfilled where possible, and only made
 *   NOT NULL when no row is empty;
 * - a unique index that existing rows violate is skipped with a warning
 *   instead of failing the migration.
 *
 * Generated from a models-built database and reviewed by hand.
 */

/** NOT NULL, unless existing rows have no value (then leave it nullable). */
const notNullIfFilled = (table, column) => `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM "${table}" WHERE "${column}" IS NULL) THEN
      ALTER TABLE "${table}" ALTER COLUMN "${column}" SET NOT NULL;
    ELSE
      RAISE WARNING '%.% has empty rows; left nullable', '${table}', '${column}';
    END IF;
  END $$;`;

/** Drop NOT NULL on a column the code never sets, if the column exists. */
const dropNotNull = (table, column) => `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}') THEN
      ALTER TABLE "${table}" ALTER COLUMN "${column}" DROP NOT NULL;
    END IF;
  END $$;`;

const foreignKey = (table, column, references, actions = 'ON UPDATE CASCADE') => `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${table}_${column}_fkey') THEN
      ALTER TABLE "${table}" ADD CONSTRAINT "${table}_${column}_fkey"
        FOREIGN KEY ("${column}") REFERENCES "${references}"(id) ${actions};
    END IF;
  END $$;`;

const index = (name, table, columns, { unique = false, where = '' } = {}) => unique
  ? `
  DO $$ BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON "${table}" (${columns})${where ? ` WHERE ${where}` : ''};
  EXCEPTION WHEN unique_violation THEN
    RAISE WARNING 'skipped unique index ${name}: existing rows are not unique';
  END $$;`
  : `CREATE INDEX IF NOT EXISTS ${name} ON "${table}" (${columns});`;

/** Copy a value from an old column into a new one, if the old column exists. */
const backfillFrom = (table, column, from) => `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${from}') THEN
      UPDATE "${table}" SET "${column}" = "${from}" WHERE "${column}" IS NULL;
    END IF;
  END $$;`;

const statements = [
  // ---------------- Tables the models use that no migration created ----------------
  `CREATE TABLE IF NOT EXISTS variant_stores (
     id SERIAL PRIMARY KEY,
     variant_id INTEGER NOT NULL,
     store_id INTEGER NOT NULL,
     quantity INTEGER DEFAULT 0,
     reserved_stock INTEGER DEFAULT 0,
     is_primary BOOLEAN DEFAULT false,
     price_adjustment NUMERIC(10,2),
     compare_at_price_adjustment NUMERIC(10,2),
     shipping_cost_adjustment NUMERIC(10,2),
     handling_days INTEGER,
     is_available BOOLEAN DEFAULT true,
     available_from TIMESTAMPTZ,
     available_to TIMESTAMPTZ,
     low_stock_threshold INTEGER,
     low_stock_notified BOOLEAN DEFAULT false,
     metadata JSONB,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );`,
  foreignKey('variant_stores', 'variant_id', 'product_variants'),
  foreignKey('variant_stores', 'store_id', 'stores'),
  index('variant_stores_unique', 'variant_stores', 'variant_id, store_id', { unique: true }),
  index('variant_stores_store_id_idx', 'variant_stores', 'store_id'),
  index('variant_stores_variant_id_idx', 'variant_stores', 'variant_id'),
  index('variant_stores_primary_idx', 'variant_stores', 'is_primary'),

  `CREATE TABLE IF NOT EXISTS user_store_roles (
     user_id INTEGER NOT NULL,
     store_id INTEGER NOT NULL,
     role_id INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     deleted_at TIMESTAMPTZ,
     PRIMARY KEY (user_id, store_id)
   );`,
  foreignKey('user_store_roles', 'user_id', 'users', 'ON UPDATE CASCADE ON DELETE CASCADE'),
  foreignKey('user_store_roles', 'store_id', 'stores', 'ON UPDATE CASCADE ON DELETE CASCADE'),
  foreignKey('user_store_roles', 'role_id', 'roles', 'ON UPDATE CASCADE ON DELETE CASCADE'),

  // ---------------- Product variants ----------------
  `ALTER TABLE product_variants
     ADD COLUMN IF NOT EXISTS store_id INTEGER,
     ADD COLUMN IF NOT EXISTS vendor_id INTEGER,
     ADD COLUMN IF NOT EXISTS is_default BOOLEAN DEFAULT false,
     ADD COLUMN IF NOT EXISTS position INTEGER,
     ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;`,
  `UPDATE product_variants v SET store_id = p.store_id
     FROM products p WHERE p.id = v.product_id AND v.store_id IS NULL;`,
  `UPDATE product_variants v SET vendor_id = p.vendor_id
     FROM products p WHERE p.id = v.product_id AND v.vendor_id IS NULL;`,
  notNullIfFilled('product_variants', 'store_id'),
  notNullIfFilled('product_variants', 'vendor_id'),
  foreignKey('product_variants', 'store_id', 'stores'),
  foreignKey('product_variants', 'vendor_id', 'vendors'),
  index('variants_store_id_idx', 'product_variants', 'store_id'),
  index('variants_is_default_idx', 'product_variants', 'is_default'),
  index('variants_store_sku_unique', 'product_variants', 'store_id, sku', { unique: true }),
  index('variants_store_barcode_unique', 'product_variants', 'store_id, barcode', { unique: true, where: 'barcode IS NOT NULL' }),

  // ---------------- Products, attributes, customers ----------------
  `ALTER TABLE products
     ADD COLUMN IF NOT EXISTS allow_backorders BOOLEAN DEFAULT false,
     ADD COLUMN IF NOT EXISTS average_rating NUMERIC(3,2) DEFAULT 0,
     ADD COLUMN IF NOT EXISTS tax_class VARCHAR(100);`,
  `ALTER TABLE attribute_values
     ADD COLUMN IF NOT EXISTS code VARCHAR(20),
     ADD COLUMN IF NOT EXISTS image_url VARCHAR(500);`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_address_id INTEGER;`,

  // ---------------- Inventory ----------------
  `ALTER TABLE inventories ADD COLUMN IF NOT EXISTS variant_id INTEGER;`,
  backfillFrom('inventories', 'variant_id', 'product_variant_id'),
  notNullIfFilled('inventories', 'variant_id'),
  foreignKey('inventories', 'variant_id', 'product_variants'),
  index('inv_variant_store_uidx', 'inventories', 'variant_id', { unique: true }),

  `ALTER TABLE inventory_reservations
     ADD COLUMN IF NOT EXISTS variant_id INTEGER,
     ADD COLUMN IF NOT EXISTS cart_item_id INTEGER;`,
  `UPDATE inventory_reservations r SET variant_id = i.variant_id
     FROM inventories i WHERE i.id = r.inventory_id AND r.variant_id IS NULL;`,
  notNullIfFilled('inventory_reservations', 'variant_id'),
  foreignKey('inventory_reservations', 'variant_id', 'product_variants'),
  foreignKey('inventory_reservations', 'cart_item_id', 'cart_items'),
  index('ir_variant_idx', 'inventory_reservations', 'variant_id'),

  // ---------------- Service bookings ----------------
  // The create migration stored the slot as scheduled_start_at/end_at; the
  // code books by date + local times at a store.
  `ALTER TABLE service_bookings
     ADD COLUMN IF NOT EXISTS variant_id INTEGER,
     ADD COLUMN IF NOT EXISTS store_id INTEGER,
     ADD COLUMN IF NOT EXISTS customer_id INTEGER,
     ADD COLUMN IF NOT EXISTS booking_date DATE,
     ADD COLUMN IF NOT EXISTS start_time TIME,
     ADD COLUMN IF NOT EXISTS end_time TIME,
     ADD COLUMN IF NOT EXISTS notes TEXT,
     ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN DEFAULT false;`,
  ...['variant_id', 'store_id', 'booking_date', 'start_time', 'end_time'].map((c) => notNullIfFilled('service_bookings', c)),
  dropNotNull('service_bookings', 'scheduled_start_at'),
  dropNotNull('service_bookings', 'scheduled_end_at'),
  foreignKey('service_bookings', 'variant_id', 'product_variants'),
  foreignKey('service_bookings', 'store_id', 'stores'),
  foreignKey('service_bookings', 'customer_id', 'customers'),
  index('sb_lookup_idx', 'service_bookings', 'variant_id, store_id, booking_date'),
  index('sb_customer_idx', 'service_bookings', 'customer_id, booking_date'),

  // ---------------- Digital deliveries ----------------
  `ALTER TABLE digital_deliveries
     ADD COLUMN IF NOT EXISTS order_item_id INTEGER,
     ADD COLUMN IF NOT EXISTS variant_id INTEGER,
     ADD COLUMN IF NOT EXISTS file_name VARCHAR(255),
     ADD COLUMN IF NOT EXISTS file_url TEXT,
     ADD COLUMN IF NOT EXISTS license_key VARCHAR(100),
     ADD COLUMN IF NOT EXISTS max_downloads INTEGER DEFAULT 3,
     ADD COLUMN IF NOT EXISTS last_downloaded_at TIMESTAMPTZ;`,
  notNullIfFilled('digital_deliveries', 'order_item_id'),
  notNullIfFilled('digital_deliveries', 'variant_id'),
  dropNotNull('digital_deliveries', 'secure_download_url'),
  foreignKey('digital_deliveries', 'order_item_id', 'order_items'),
  foreignKey('digital_deliveries', 'variant_id', 'product_variants'),
  index('dd_order_item_idx', 'digital_deliveries', 'order_item_id'),
  index('dd_variant_idx', 'digital_deliveries', 'variant_id'),

  // ---------------- Timestamps the models expect ----------------
  // search_documents rows are written by triggers, so these need defaults.
  `ALTER TABLE search_documents
     ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
     ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now();`,
  `ALTER TABLE two_factor_auths ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`,

  // ---------------- Required columns the code never sets ----------------
  dropNotNull('categories', 'slug'),
  dropNotNull('tags', 'vendor_id'),
  dropNotNull('attributes', 'code'),
  // NULL = platform attribute (AttributeModel).
  dropNotNull('attributes', 'vendor_id'),
  // CartService creates carts with customer_id + status only; expiry is
  // set when an item is added. Vendors may create products without a section.
  dropNotNull('carts', 'session_token'),
  dropNotNull('carts', 'expires_at'),
  dropNotNull('products', 'section_id'),
];

module.exports = {
  async up(queryInterface) {
    for (const sql of statements) await queryInterface.sequelize.query(sql);
  },

  async down() {
    // Columns and tables added here may hold data and may have existed
    // before (added by hand), so nothing is removed.
  },
};
