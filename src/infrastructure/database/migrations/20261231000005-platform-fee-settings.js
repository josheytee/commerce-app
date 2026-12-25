'use strict';

/**
 * Fee, tax & settlement work, phase 2.
 *
 * - platform_settings: settings staff change at run time (one JSON value
 *   per key, validated by the code that owns the key). No rows are
 *   inserted: until staff save settings, the code's defaults apply, which
 *   match how checkout worked before (VAT 7.5% on everything, commission
 *   from PLATFORM_COMMISSION_RATE, vendor bears the fee, no service charge).
 * - vendors.platform_fee_bearer: the vendor's choice of who pays the
 *   platform fee; null follows the platform default.
 * - orders.service_charge_bearer: who bore the order's service charge
 *   (null when there was none).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await queryInterface.createTable('platform_settings', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      key: { type: Sequelize.STRING(64), allowNull: false, unique: true },
      value: { type: Sequelize.JSONB, allowNull: false },
      updated_by: { type: Sequelize.INTEGER, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    const vendors = await queryInterface.describeTable('vendors');
    if (!vendors.platform_fee_bearer) {
      await queryInterface.addColumn('vendors', 'platform_fee_bearer', { type: Sequelize.STRING(10), allowNull: true });
    }
    const orders = await queryInterface.describeTable('orders');
    if (!orders.service_charge_bearer) {
      await queryInterface.addColumn('orders', 'service_charge_bearer', { type: Sequelize.STRING(10), allowNull: true });
    }
    await q(`
      DO $$ BEGIN
        ALTER TABLE vendors ADD CONSTRAINT vendors_platform_fee_bearer_chk
          CHECK (platform_fee_bearer IS NULL OR platform_fee_bearer IN ('vendor', 'customer'));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await q(`
      DO $$ BEGIN
        ALTER TABLE orders ADD CONSTRAINT orders_service_charge_bearer_chk
          CHECK (service_charge_bearer IS NULL OR service_charge_bearer IN ('vendor', 'customer'));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_service_charge_bearer_chk`);
    await q(`ALTER TABLE vendors DROP CONSTRAINT IF EXISTS vendors_platform_fee_bearer_chk`);
    const orders = await queryInterface.describeTable('orders');
    if (orders.service_charge_bearer) await queryInterface.removeColumn('orders', 'service_charge_bearer');
    const vendors = await queryInterface.describeTable('vendors');
    if (vendors.platform_fee_bearer) await queryInterface.removeColumn('vendors', 'platform_fee_bearer');
    await queryInterface.dropTable('platform_settings');
  },
};
