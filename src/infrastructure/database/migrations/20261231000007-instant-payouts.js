'use strict';

/**
 * Fee, tax & settlement work, phase 4 (instant settlement).
 *
 * - vendors.instant_payouts_enabled: staff turn instant payouts on per
 *   vendor. Off for everyone.
 * - vendor_payouts.fee_amount: the instant payout fee kept by Ojalanta. The
 *   ledger is debited the payout amount; the transfer sends amount - fee.
 *   0 for every other payout (all existing rows).
 * - vendor_payouts.source may be 'instant'.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const vendors = await queryInterface.describeTable('vendors');
    if (!vendors.instant_payouts_enabled) {
      await queryInterface.addColumn('vendors', 'instant_payouts_enabled', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
    const payouts = await queryInterface.describeTable('vendor_payouts');
    if (!payouts.fee_amount) {
      await queryInterface.addColumn('vendor_payouts', 'fee_amount', {
        type: Sequelize.DECIMAL(14, 2),
        allowNull: false,
        defaultValue: 0,
      });
    }
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_source_chk"`);
    await q(
      `ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_source_chk"
         CHECK ("source" IN ('vendor', 'scheduled', 'retry', 'instant'))`,
    );
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_fee_chk"`);
    await q(
      `ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_fee_chk"
         CHECK ("fee_amount" >= 0 AND "fee_amount" < "amount" AND ("fee_amount" = 0 OR "source" = 'instant'))`,
    );
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const [[{ n }]] = await queryInterface.sequelize.query(
      `SELECT count(*)::int AS n FROM "vendor_payouts" WHERE "source" = 'instant'`,
    );
    if (n > 0) throw new Error(`${n} instant payouts exist; cannot remove the instant source`);
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_fee_chk"`);
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_source_chk"`);
    await q(
      `ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_source_chk"
         CHECK ("source" IN ('vendor', 'scheduled', 'retry'))`,
    );
    await queryInterface.removeColumn('vendor_payouts', 'fee_amount');
    await queryInterface.removeColumn('vendors', 'instant_payouts_enabled');
  },
};
