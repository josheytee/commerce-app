'use strict';

/**
 * order_items.status values the code writes but migrations never created
 * (the table was made with pending/processing/fulfilled/cancelled/refunded).
 * Without 'shipped', a rider pickup or a handover to the rider failed with
 * "invalid input value for enum enum_order_item_status"; delivery and
 * completion hit the same for 'delivered' and 'completed'.
 * Enum values can't be dropped in Postgres, so down is a no-op.
 */
const VALUES = [
  'picked',
  'packed',
  'shipped',
  'delivered',
  'completed',
  'partially_refunded',
  'FULFILLED',
  'PARTIALLY_FULFILLED',
];

module.exports = {
  async up(queryInterface) {
    for (const value of VALUES) {
      await queryInterface.sequelize.query(
        `ALTER TYPE "enum_order_item_status" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  },

  async down() {},
};
