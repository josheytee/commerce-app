'use strict';

/**
 * Indexes for the vendor list filters and summaries: orders and ledger
 * entries by vendor and date (date-range filters and newest-first pages),
 * and bookings by store and day (the bookings list joins stores).
 */
module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`CREATE INDEX IF NOT EXISTS "orders_vendor_created_idx" ON "orders" ("vendor_id", "created_at")`);
    await q(`CREATE INDEX IF NOT EXISTS "vle_vendor_created_idx" ON "vendor_ledger_entries" ("vendor_id", "created_at")`);
    await q(`CREATE INDEX IF NOT EXISTS "sb_store_date_idx" ON "service_bookings" ("store_id", "booking_date")`);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`DROP INDEX IF EXISTS "sb_store_date_idx"`);
    await q(`DROP INDEX IF EXISTS "vle_vendor_created_idx"`);
    await q(`DROP INDEX IF EXISTS "orders_vendor_created_idx"`);
  },
};
