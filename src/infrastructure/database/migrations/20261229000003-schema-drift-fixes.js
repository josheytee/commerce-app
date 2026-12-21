'use strict';

/**
 * P0-6: make the migrated schema accept what the code writes. Found by
 * comparing a migrated database with the models (test/integration/
 * migrations.int-spec.ts), and by running the integration suite on the
 * migrated schema.
 *
 * - Enum values the code uses but the migrations never added:
 *     inventories.stock_status   on_backorder (set by InventoryModel hooks)
 *     orders.status              failed
 *     order_items.fulfillment_type pickup
 *     addresses.address_type     warehouse, returns
 * - roles.description: NOT NULL in the migrations, optional in the model.
 * - Foreign keys pointing at the wrong table:
 *     fulfillment_items.fulfillment_id -> fulfillments (was orders)
 *     fulfillment_items.order_item_id  -> order_items  (was stores)
 *     roles.created_by_vendor_id       -> vendors      (was roles)
 *   Added NOT VALID, then validated; rows that break them are left as they
 *   are (logged as a count) rather than failing the deploy.
 * - inventories.stock_status: a database trigger (migration
 *   202604010400017-create-search-triggers) recomputed it on every write with
 *   rules that disagree with InventoryModel: it ignored reserved units (10 in
 *   stock, 10 held -> "in_stock"), ignored backorders at 0, and wrote
 *   'backorder' instead of 'on_backorder'. The trigger now applies the same
 *   rules as the model: not tracked -> in_stock; available above the
 *   threshold -> in_stock; any available -> low_stock; none and backorders
 *   on -> on_backorder; else out_of_stock. Existing rows are recomputed.
 * - Uniqueness:
 *     product_variants.sku was unique across the whole platform, so two
 *     shops could not both use "TSHIRT-RED". The rule the models declare,
 *     unique per store (variants_store_sku_unique), already exists; the
 *     global index is dropped.
 *     sections.slug was unique across the platform; now per store.
 *
 * Idempotent. Enum values cannot be removed in Postgres, so down() only
 * restores the constraints that are safe to restore.
 */

async function enumTypeOf(q, table, column) {
  const [row] = await q.sequelize.query(
    `SELECT udt_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = :table AND column_name = :column`,
    { replacements: { table, column }, type: 'SELECT' },
  );
  return row && row.udt_name;
}

async function addEnumValues(q, table, column, values) {
  const type = await enumTypeOf(q, table, column);
  if (!type || !type.startsWith('enum_')) return;
  for (const v of values) {
    // ADD VALUE cannot use bind parameters; values are constants above.
    await q.sequelize.query(`ALTER TYPE "${type}" ADD VALUE IF NOT EXISTS '${v}'`);
  }
}

async function constraintsOn(q, table, column, type) {
  return q.sequelize.query(
    `SELECT tc.constraint_name, ccu.table_name AS ref_table
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
     WHERE tc.table_schema = 'public' AND tc.constraint_type = :type
       AND tc.table_name = :table AND kcu.column_name = :column`,
    { replacements: { table, column, type }, type: 'SELECT' },
  );
}

async function pointForeignKey(q, table, column, refTable, onDelete) {
  const existing = await constraintsOn(q, table, column, 'FOREIGN KEY');
  if (existing.some((c) => c.ref_table === refTable)) return;
  for (const c of existing) {
    await q.sequelize.query(`ALTER TABLE "${table}" DROP CONSTRAINT "${c.constraint_name}"`);
  }
  const name = `${table}_${column}_fkey`;
  await q.sequelize.query(
    `ALTER TABLE "${table}" ADD CONSTRAINT "${name}" FOREIGN KEY ("${column}")
     REFERENCES "${refTable}" (id) ON UPDATE CASCADE ON DELETE ${onDelete} NOT VALID`,
  );
  try {
    await q.sequelize.query(`ALTER TABLE "${table}" VALIDATE CONSTRAINT "${name}"`);
  } catch (e) {
    // Only rows that break the key are tolerated; anything else (a lock or
    // statement timeout) must fail the migration, not pass silently.
    if ((e.original && e.original.code) !== '23503' && (e.parent && e.parent.code) !== '23503') throw e;
    const [{ n }] = await q.sequelize.query(
      `SELECT COUNT(*)::int AS n FROM "${table}" t
       WHERE t."${column}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "${refTable}" r WHERE r.id = t."${column}")`,
      { type: 'SELECT' },
    );
    console.log(`[migration] ${table}.${column} -> ${refTable}: ${n} existing row(s) don't match; constraint kept NOT VALID (applies to new rows)`);
  }
}

/** Drops every full (non-partial) unique index/constraint on exactly these columns. */
async function dropUniqueOn(q, table, columns) {
  const rows = await q.sequelize.query(
    `SELECT ic.relname AS index_name, con.conname AS constraint_name
     FROM pg_index i
     JOIN pg_class t ON t.oid = i.indrelid AND t.relname = :table
     JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
     JOIN pg_class ic ON ic.oid = i.indexrelid
     LEFT JOIN pg_constraint con ON con.conindid = i.indexrelid
     WHERE i.indisunique AND NOT i.indisprimary AND i.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
            FROM pg_attribute a
            WHERE a.attrelid = t.oid AND a.attnum = ANY(i.indkey)) = :cols::text[]`,
    { replacements: { table, cols: `{${[...columns].sort().join(',')}}` }, type: 'SELECT' },
  );
  for (const r of rows) {
    if (r.constraint_name) await q.sequelize.query(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${r.constraint_name}"`);
    else await q.sequelize.query(`DROP INDEX IF EXISTS "${r.index_name}"`);
  }
}

module.exports = {
  async up(queryInterface) {
    const q = queryInterface;

    await addEnumValues(q, 'inventories', 'stock_status', ['on_backorder']);
    await addEnumValues(q, 'orders', 'status', ['failed']);
    await addEnumValues(q, 'order_items', 'fulfillment_type', ['pickup']);
    await addEnumValues(q, 'addresses', 'address_type', ['warehouse', 'returns']);

    await q.sequelize.query('ALTER TABLE roles ALTER COLUMN description DROP NOT NULL');

    // Stock status: same rules as InventoryModel.syncStockStatus.
    await q.sequelize.query(`
      CREATE OR REPLACE FUNCTION calculate_stock_status(
        p_stock_quantity INTEGER,
        p_reserved_quantity INTEGER,
        p_low_threshold INTEGER,
        p_allow_backorders BOOLEAN,
        p_track_quantity BOOLEAN DEFAULT TRUE
      ) RETURNS VARCHAR(20) AS $$
      DECLARE
        v_available INTEGER := COALESCE(p_stock_quantity, 0) - COALESCE(p_reserved_quantity, 0);
      BEGIN
        IF NOT COALESCE(p_track_quantity, TRUE) THEN RETURN 'in_stock';
        ELSIF v_available > COALESCE(p_low_threshold, 0) THEN RETURN 'in_stock';
        ELSIF v_available > 0 THEN RETURN 'low_stock';
        ELSIF COALESCE(p_allow_backorders, FALSE) THEN RETURN 'on_backorder';
        ELSE RETURN 'out_of_stock';
        END IF;
      END;
      $$ LANGUAGE plpgsql IMMUTABLE;
    `);
    await q.sequelize.query(`
      CREATE OR REPLACE FUNCTION update_inventory_quantities()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.quantity := COALESCE(NEW.stock_quantity, 0) - COALESCE(NEW.reserved_quantity, 0);
        NEW.stock_status := calculate_stock_status(
          NEW.stock_quantity, NEW.reserved_quantity, NEW.low_stock_threshold,
          NEW.allow_backorders, NEW.track_quantity
        );
        NEW.updated_at := NOW();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    // The old 4-argument version would otherwise stay as a separate overload
    // with the old rules (and make 4-argument calls ambiguous).
    await q.sequelize.query(
      'DROP FUNCTION IF EXISTS calculate_stock_status(integer, integer, integer, boolean)',
    );
    // Recompute only rows whose status is wrong (the trigger fires on this
    // update): no blanket updated_at churn, product re-syncs or long locks.
    await q.sequelize.query(`
      UPDATE inventories SET stock_quantity = stock_quantity
      WHERE stock_status::text IS DISTINCT FROM calculate_stock_status(
        stock_quantity, reserved_quantity, low_stock_threshold, allow_backorders, track_quantity)`);

    await pointForeignKey(q, 'fulfillment_items', 'fulfillment_id', 'fulfillments', 'CASCADE');
    await pointForeignKey(q, 'fulfillment_items', 'order_item_id', 'order_items', 'CASCADE');
    await pointForeignKey(q, 'roles', 'created_by_vendor_id', 'vendors', 'SET NULL');

    // SKU: per store (the index the models declare), not platform-wide. The
    // replacements are created before the global index goes, so the table is
    // never without uniqueness. Variants without a store keep a platform-wide
    // rule (NULL store ids never collide in the per-store index).
    await q.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS variants_store_sku_unique ON product_variants (store_id, sku)',
    );
    await q.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS variants_storeless_sku_unique ON product_variants (sku) WHERE store_id IS NULL',
    );
    await dropUniqueOn(q, 'product_variants', ['sku']);

    // Section slug: per store, not platform-wide (same order).
    await q.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS sections_store_slug_unique ON sections (store_id, slug)',
    );
    await dropUniqueOn(q, 'sections', ['slug']);
  },

  async down(queryInterface) {
    // Only the uniqueness changes are reversed (and only if the data allows).
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS sections_store_slug_unique');
    await queryInterface.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS sections_slug_unique ON sections (slug)',
    );
    await queryInterface.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS variants_sku_unique ON product_variants (sku)',
    );
  },
};
