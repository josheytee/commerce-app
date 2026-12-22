'use strict';

/**
 * Security cleanup (P0-2). Stores used to accept any address_id from the
 * vendor, so a store could point at a customer's (or another store's)
 * address and show it back to the vendor. Unlink every store whose
 * address_id is not one of that store's own addresses.
 *
 * Logs only how many stores were unlinked, never the addresses. To see
 * which stores were affected before running this (for the incident record),
 * run the SELECT below by hand.
 *
 * Idempotent. down() is a no-op: the old links were invalid.
 */
const FOREIGN_LINKS = `
  FROM stores s
  WHERE s.address_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM addresses a
      WHERE a.id = s.address_id
        AND a.addressable_type = 'store'
        AND a.addressable_id = s.id
    )`;

module.exports = {
  async up(queryInterface) {
    const [rows] = await queryInterface.sequelize.query(`SELECT s.id ${FOREIGN_LINKS}`);
    if (!rows.length) return;
    await queryInterface.sequelize.query(
      `UPDATE stores SET address_id = NULL WHERE id IN (SELECT s.id ${FOREIGN_LINKS})`,
    );
    console.log(`[migration] unlinked ${rows.length} store(s) from addresses they don't own`);
  },

  async down() {
    // Nothing to restore: those links were never valid.
  },
};
