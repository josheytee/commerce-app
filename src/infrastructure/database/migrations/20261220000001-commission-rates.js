'use strict';

/** Per-vendor commission rate, and the rate frozen on each order. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const vendors = await queryInterface.describeTable('vendors');
    if (!vendors.commission_rate) {
      await queryInterface.addColumn('vendors', 'commission_rate', { type: Sequelize.DECIMAL(5, 4), allowNull: true });
    }
    const orders = await queryInterface.describeTable('orders');
    if (!orders.commission_rate) {
      await queryInterface.addColumn('orders', 'commission_rate', { type: Sequelize.DECIMAL(5, 4), allowNull: true });
    }
  },

  async down(queryInterface) {
    const vendors = await queryInterface.describeTable('vendors');
    if (vendors.commission_rate) await queryInterface.removeColumn('vendors', 'commission_rate');
    const orders = await queryInterface.describeTable('orders');
    if (orders.commission_rate) await queryInterface.removeColumn('orders', 'commission_rate');
  },
};
