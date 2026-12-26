'use strict';

/**
 * Verified-purchase product reviews.
 *
 * - reviews: each new review belongs to one delivered order item (unique), and
 *   carries the customer, order, product, variant, vendor and store it was
 *   written for, a moderation status (published | hidden | removed) and who
 *   moderated it. title and content become optional (a rating alone is a
 *   review). Rows written before this (none are known: nothing wrote to the
 *   table) keep null links and are never shown or counted.
 * - products / vendors: star distribution next to the existing average and
 *   count columns.
 * - Backfill: every product's and vendor's figures are recomputed from
 *   published reviews. This replaces the random ratings the vendor seeder
 *   used to write with the real ones (none yet).
 */
const STARS = [1, 2, 3, 4, 5];

async function addMissing(queryInterface, table, columns) {
  const existing = await queryInterface.describeTable(table);
  for (const [name, def] of Object.entries(columns)) {
    if (!existing[name]) await queryInterface.addColumn(table, name, def);
  }
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const ref = (table, onDelete = 'RESTRICT') => ({
      references: { model: table, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });

    await addMissing(queryInterface, 'reviews', {
      customer_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('customers', 'CASCADE') },
      order_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('orders') },
      order_item_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('order_items') },
      product_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('products') },
      variant_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('product_variants', 'SET NULL') },
      vendor_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('vendors') },
      store_id: { type: Sequelize.INTEGER, allowNull: true, ...ref('stores', 'SET NULL') },
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'published' },
      moderated_at: { type: Sequelize.DATE, allowNull: true },
      moderated_by: { type: Sequelize.INTEGER, allowNull: true, ...ref('users', 'SET NULL') },
      moderation_reason: { type: Sequelize.TEXT, allowNull: true },
    });
    await q(`ALTER TABLE "reviews" ALTER COLUMN "title" DROP NOT NULL`);
    await q(`ALTER TABLE "reviews" ALTER COLUMN "content" DROP NOT NULL`);

    await q(`ALTER TABLE "reviews" DROP CONSTRAINT IF EXISTS "reviews_status_chk"`);
    await q(
      `ALTER TABLE "reviews" ADD CONSTRAINT "reviews_status_chk"
         CHECK ("status" IN ('published', 'hidden', 'removed'))`,
    );
    // A review of an order item is 1-5 stars (older generic rows are left alone).
    await q(`ALTER TABLE "reviews" DROP CONSTRAINT IF EXISTS "reviews_item_rating_chk"`);
    await q(
      `ALTER TABLE "reviews" ADD CONSTRAINT "reviews_item_rating_chk"
         CHECK ("order_item_id" IS NULL OR ("rating" BETWEEN 1 AND 5
           AND "customer_id" IS NOT NULL AND "order_id" IS NOT NULL
           AND "product_id" IS NOT NULL AND "vendor_id" IS NOT NULL))`,
    );

    // One review per order item: two tabs submitting at once get one row.
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "reviews_order_item_unique" ON "reviews" ("order_item_id")`,
    );
    await q(
      `CREATE INDEX IF NOT EXISTS "reviews_product_status_created_idx"
         ON "reviews" ("product_id", "status", "created_at")`,
    );
    await q(
      `CREATE INDEX IF NOT EXISTS "reviews_vendor_status_created_idx"
         ON "reviews" ("vendor_id", "status", "created_at")`,
    );
    await q(`CREATE INDEX IF NOT EXISTS "reviews_customer_idx" ON "reviews" ("customer_id")`);
    await q(
      `CREATE INDEX IF NOT EXISTS "reviews_status_created_idx" ON "reviews" ("status", "created_at")`,
    );

    const counts = Object.fromEntries(
      STARS.map((s) => [
        `rating_count_${s}`,
        { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      ]),
    );
    await addMissing(queryInterface, 'products', counts);
    await addMissing(queryInterface, 'vendors', counts);

    // Backfill from published reviews of order items (the only ones counted).
    const agg = (key) => `
      SELECT x."id",
             COUNT(r."id")::int AS n,
             COALESCE(ROUND(AVG(r."rating")::numeric, 2), 0) AS avg,
             ${STARS.map((s) => `COUNT(r."id") FILTER (WHERE r."rating" = ${s})::int AS c${s}`).join(',\n             ')}
        FROM "${key === 'product_id' ? 'products' : 'vendors'}" x
        LEFT JOIN "reviews" r
          ON r."${key}" = x."id" AND r."status" = 'published' AND r."order_item_id" IS NOT NULL
       GROUP BY x."id"`;
    const set = STARS.map((s) => `"rating_count_${s}" = a.c${s}`).join(', ');
    await q(
      `UPDATE "products" p SET "total_ratings" = a.n, "average_rating" = a.avg, ${set}
         FROM (${agg('product_id')}) a WHERE p."id" = a."id"`,
    );
    await q(
      `UPDATE "vendors" v SET "total_ratings" = a.n, "total_reviews" = a.n, "rating_average" = a.avg, ${set}
         FROM (${agg('vendor_id')}) a WHERE v."id" = a."id"`,
    );
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const [[{ n }]] = await queryInterface.sequelize.query(
      `SELECT count(*)::int AS n FROM "reviews" WHERE "order_item_id" IS NOT NULL`,
    );
    if (n > 0) throw new Error(`${n} order item reviews exist; cannot undo product reviews`);
    for (const table of ['products', 'vendors']) {
      for (const s of STARS) await queryInterface.removeColumn(table, `rating_count_${s}`);
    }
    for (const idx of [
      'reviews_status_created_idx',
      'reviews_customer_idx',
      'reviews_vendor_status_created_idx',
      'reviews_product_status_created_idx',
      'reviews_order_item_unique',
    ]) {
      await q(`DROP INDEX IF EXISTS "${idx}"`);
    }
    await q(`ALTER TABLE "reviews" DROP CONSTRAINT IF EXISTS "reviews_item_rating_chk"`);
    await q(`ALTER TABLE "reviews" DROP CONSTRAINT IF EXISTS "reviews_status_chk"`);
    for (const col of [
      'moderation_reason',
      'moderated_by',
      'moderated_at',
      'status',
      'store_id',
      'vendor_id',
      'variant_id',
      'product_id',
      'order_item_id',
      'order_id',
      'customer_id',
    ]) {
      await queryInterface.removeColumn('reviews', col);
    }
    // title/content stay nullable: making them NOT NULL again could fail on new rows.
  },
};
