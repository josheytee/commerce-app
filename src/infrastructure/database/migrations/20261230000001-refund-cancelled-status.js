'use strict';

/**
 * Refunds staff void before any money moved (pending, or failed at the
 * provider) get the status 'cancelled', so they no longer count as in
 * flight. Enum values can't be dropped in Postgres, so down is a no-op.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `ALTER TYPE "enum_refunds_status" ADD VALUE IF NOT EXISTS 'cancelled'`,
    );
  },

  async down() {},
};
