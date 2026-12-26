'use strict';

/**
 * Record each part of an order's money separately (fee, tax & settlement
 * work, phase 1). Existing orders are not rewritten: the new columns take
 * neutral defaults (platform fee borne by the vendor, no customer fee, no
 * service charge) and vendor_earnings / vat_rate stay null, which the code
 * reads as "placed before these were recorded" and values by the rule of
 * the time (total − platform fee).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const orders = await queryInterface.describeTable('orders');
    const add = async (name, spec) => {
      if (!orders[name]) await queryInterface.addColumn('orders', name, spec);
    };
    await add('vat_rate', { type: Sequelize.DECIMAL(5, 4), allowNull: true });
    await add('platform_fee_bearer', { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'vendor' });
    await add('customer_fee_amount', { type: Sequelize.DECIMAL(12, 2), allowNull: false, defaultValue: 0 });
    await add('service_charge_amount', { type: Sequelize.DECIMAL(12, 2), allowNull: false, defaultValue: 0 });
    await add('vendor_earnings', { type: Sequelize.DECIMAL(12, 2), allowNull: true });
    await queryInterface.sequelize.query(`
      DO $$ BEGIN
        ALTER TABLE orders ADD CONSTRAINT orders_platform_fee_bearer_chk
          CHECK (platform_fee_bearer IN ('vendor', 'customer'));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_platform_fee_bearer_chk`);
    const orders = await queryInterface.describeTable('orders');
    for (const name of ['vendor_earnings', 'service_charge_amount', 'customer_fee_amount', 'platform_fee_bearer', 'vat_rate']) {
      if (orders[name]) await queryInterface.removeColumn('orders', name);
    }
  },
};
