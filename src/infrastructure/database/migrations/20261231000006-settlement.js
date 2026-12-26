'use strict';

/**
 * Fee, tax & settlement work, phase 3 (settlement).
 *
 * vendor_payouts:
 * - source: who asked for it: the vendor, the daily scheduled run, or staff
 *   retrying a failed payout. Existing rows are vendor requests.
 * - requested_by becomes nullable: scheduled payouts have no requesting user.
 * - retry_of: the failed payout a retry replaces; at most one retry each.
 * - provider_amount / provider_fee / provider_status: what the payment
 *   provider last reported for the transfer, for reconciliation.
 *
 * No data changes. The settlement settings live in platform_settings
 * (key `settlement`); until staff save them the hold stays as before.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const cols = await queryInterface.describeTable('vendor_payouts');
    if (!cols.source) {
      await queryInterface.addColumn('vendor_payouts', 'source', {
        type: Sequelize.STRING(20),
        allowNull: false,
        defaultValue: 'vendor',
      });
    }
    if (!cols.retry_of) {
      await queryInterface.addColumn('vendor_payouts', 'retry_of', {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'vendor_payouts', key: 'id' },
        onDelete: 'RESTRICT',
      });
    }
    if (!cols.provider_amount) {
      await queryInterface.addColumn('vendor_payouts', 'provider_amount', { type: Sequelize.DECIMAL(14, 2), allowNull: true });
    }
    if (!cols.provider_fee) {
      await queryInterface.addColumn('vendor_payouts', 'provider_fee', { type: Sequelize.DECIMAL(14, 2), allowNull: true });
    }
    if (!cols.provider_status) {
      await queryInterface.addColumn('vendor_payouts', 'provider_status', { type: Sequelize.STRING(20), allowNull: true });
    }
    await queryInterface.changeColumn('vendor_payouts', 'requested_by', { type: Sequelize.INTEGER, allowNull: true });
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_source_chk"`);
    await q(
      `ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_source_chk"
         CHECK ("source" IN ('vendor', 'scheduled', 'retry'))`,
    );
    await q(
      `ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_requested_by_chk"`,
    );
    await q(
      `ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_requested_by_chk"
         CHECK ("requested_by" IS NOT NULL OR "source" = 'scheduled')`,
    );
    await q(
      `CREATE UNIQUE INDEX IF NOT EXISTS "vendor_payouts_retry_of_uq" ON "vendor_payouts" ("retry_of") WHERE "retry_of" IS NOT NULL`,
    );
  },

  async down(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`DROP INDEX IF EXISTS "vendor_payouts_retry_of_uq"`);
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_requested_by_chk"`);
    await q(`ALTER TABLE "vendor_payouts" DROP CONSTRAINT IF EXISTS "vendor_payouts_source_chk"`);
    // Scheduled payouts have no requester; they cannot survive NOT NULL.
    const [[{ n }]] = await queryInterface.sequelize.query(
      `SELECT count(*)::int AS n FROM "vendor_payouts" WHERE "requested_by" IS NULL`,
    );
    if (n > 0) throw new Error(`${n} scheduled payouts have no requester; cannot make requested_by NOT NULL`);
    await queryInterface.changeColumn('vendor_payouts', 'requested_by', { type: Sequelize.INTEGER, allowNull: false });
    for (const c of ['provider_status', 'provider_fee', 'provider_amount', 'retry_of', 'source']) {
      await queryInterface.removeColumn('vendor_payouts', c);
    }
  },
};
