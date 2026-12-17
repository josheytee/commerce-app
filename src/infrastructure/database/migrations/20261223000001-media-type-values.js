'use strict';

/**
 * media.type values the code uses but migrations never created. Without
 * 'variant_image', every product detail query (it loads variant images)
 * failed with "invalid input value for enum enum_media_type".
 * Enum values can't be dropped in Postgres, so down is a no-op.
 */
const VALUES = ['variant_image', 'vendor', 'product'];

module.exports = {
  async up(queryInterface) {
    for (const value of VALUES) {
      await queryInterface.sequelize.query(
        `ALTER TYPE "enum_media_type" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  },

  async down() {},
};
