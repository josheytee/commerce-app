'use strict';

/**
 * Inventory management V1.
 *
 * - inventory_movements: an append-only history of every change to a
 *   variant's stock on hand or reserved quantity. A trigger refuses UPDATE
 *   and DELETE, so history can't be edited from the app or by hand.
 *   No foreign keys: the history outlives the rows it describes.
 * - An opening balance row for every physical variant that holds stock now,
 *   so each variant's history adds up to its current figures.
 * - inventories.low_stock_notified_at: when the vendor was last told the
 *   variant ran low (cleared once stock recovers), so one alert per dip.
 * - product_variants(vendor_id) index for vendor-wide inventory lists.
 */
const TYPES = [
  'initial_stock',
  'manual_addition',
  'manual_deduction',
  'stock_correction',
  'order_reservation',
  'reservation_release',
  'sale',
  'sale_reversal',
  'customer_return',
];

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    await q(`
      DO $$ BEGIN
        CREATE TYPE "enum_inventory_movements_movement_type" AS ENUM (${TYPES.map((t) => `'${t}'`).join(', ')});
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS "inventory_movements" (
        "id" SERIAL PRIMARY KEY,
        "inventory_id" INTEGER,
        "variant_id" INTEGER NOT NULL,
        "product_id" INTEGER NOT NULL,
        "vendor_id" INTEGER NOT NULL,
        "store_id" INTEGER,
        "movement_type" "enum_inventory_movements_movement_type" NOT NULL,
        "stock_before" INTEGER NOT NULL,
        "stock_change" INTEGER NOT NULL,
        "stock_after" INTEGER NOT NULL,
        "reserved_before" INTEGER NOT NULL,
        "reserved_change" INTEGER NOT NULL,
        "reserved_after" INTEGER NOT NULL,
        "reason" VARCHAR(50),
        "note" TEXT,
        "order_id" INTEGER,
        "order_item_id" INTEGER,
        "reservation_id" INTEGER,
        "actor_type" VARCHAR(20) NOT NULL,
        "actor_id" INTEGER,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        CONSTRAINT "inv_mov_stock_adds_up" CHECK ("stock_after" = "stock_before" + "stock_change"),
        CONSTRAINT "inv_mov_reserved_adds_up" CHECK ("reserved_after" = "reserved_before" + "reserved_change")
      );
    `);

    await q(`CREATE INDEX IF NOT EXISTS "inv_mov_vendor_created_idx" ON "inventory_movements" ("vendor_id", "created_at" DESC, "id" DESC)`);
    await q(`CREATE INDEX IF NOT EXISTS "inv_mov_variant_created_idx" ON "inventory_movements" ("variant_id", "created_at" DESC)`);
    await q(`CREATE INDEX IF NOT EXISTS "inv_mov_vendor_type_idx" ON "inventory_movements" ("vendor_id", "movement_type")`);
    await q(`CREATE INDEX IF NOT EXISTS "inv_mov_order_idx" ON "inventory_movements" ("order_id") WHERE "order_id" IS NOT NULL`);

    await q(`
      CREATE OR REPLACE FUNCTION inventory_movements_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'inventory_movements is append-only: % is not allowed', TG_OP;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await q(`DROP TRIGGER IF EXISTS "inventory_movements_append_only" ON "inventory_movements"`);
    await q(`
      CREATE TRIGGER "inventory_movements_append_only"
      BEFORE UPDATE OR DELETE ON "inventory_movements"
      FOR EACH ROW EXECUTE FUNCTION inventory_movements_append_only();
    `);

    await q(`ALTER TABLE "inventories" ADD COLUMN IF NOT EXISTS "low_stock_notified_at" TIMESTAMP WITH TIME ZONE`);
    await q(`CREATE INDEX IF NOT EXISTS "variants_vendor_id_idx" ON "product_variants" ("vendor_id")`);

    // Opening balance: physical variants that hold stock or reservations now.
    await q(`
      INSERT INTO "inventory_movements" (
        "inventory_id", "variant_id", "product_id", "vendor_id", "store_id", "movement_type",
        "stock_before", "stock_change", "stock_after",
        "reserved_before", "reserved_change", "reserved_after",
        "reason", "actor_type", "created_at"
      )
      SELECT i.id, v.id, v.product_id, v.vendor_id, v.store_id, 'initial_stock',
             0, COALESCE(i.stock_quantity, 0), COALESCE(i.stock_quantity, 0),
             0, COALESCE(i.reserved_quantity, 0), COALESCE(i.reserved_quantity, 0),
             'opening_balance', 'system', NOW()
      FROM "inventories" i
      JOIN "product_variants" v ON v.id = i.variant_id
      JOIN "products" p ON p.id = v.product_id
      WHERE p.product_type NOT IN ('digital', 'service')
        AND (COALESCE(i.stock_quantity, 0) <> 0 OR COALESCE(i.reserved_quantity, 0) <> 0)
        AND NOT EXISTS (SELECT 1 FROM "inventory_movements" m WHERE m.variant_id = v.id);
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`DROP INDEX IF EXISTS "variants_vendor_id_idx"`);
    await q(`ALTER TABLE "inventories" DROP COLUMN IF EXISTS "low_stock_notified_at"`);
    await q(`DROP TABLE IF EXISTS "inventory_movements"`);
    await q(`DROP FUNCTION IF EXISTS inventory_movements_append_only()`);
    await q(`DROP TYPE IF EXISTS "enum_inventory_movements_movement_type"`);
  },
};
