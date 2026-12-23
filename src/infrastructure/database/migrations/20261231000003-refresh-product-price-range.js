'use strict';

/**
 * Recalculate every product's stored price range from its live variants.
 * Price edits and variant removals used to skip the refresh (bulk writes
 * don't run the variant model's hook), so some products show old prices.
 * Products with no live variants are left as they are.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      UPDATE products p
      SET min_variant_price = r.min_price,
          max_variant_price = r.max_price
      FROM (
        SELECT product_id, MIN(price) AS min_price, MAX(price) AS max_price
        FROM product_variants
        WHERE deleted_at IS NULL AND price IS NOT NULL
        GROUP BY product_id
      ) r
      WHERE p.id = r.product_id
        AND (p.min_variant_price IS DISTINCT FROM r.min_price
          OR p.max_variant_price IS DISTINCT FROM r.max_price)
    `);
  },

  // Data only: the old values were wrong, there is nothing to restore
  async down() {},
};
