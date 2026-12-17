'use strict';

/** Vendor verification can reject an application: add 'rejected' to vendor status. */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `ALTER TYPE "enum_vendors_status" ADD VALUE IF NOT EXISTS 'rejected';`,
    );
  },

  async down(queryInterface) {
    // Postgres can't drop an enum value; move rejected vendors back to pending.
    await queryInterface.sequelize.query(
      `UPDATE "vendors" SET "status" = 'pending' WHERE "status" = 'rejected';`,
    );
  },
};
