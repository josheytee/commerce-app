'use strict';

/** Append-only vendor ledger: what the platform owes each vendor. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('vendor_ledger_entries')) return;
    await queryInterface.createTable('vendor_ledger_entries', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'vendors', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      type: { type: Sequelize.STRING(30), allowNull: false },
      amount: { type: Sequelize.DECIMAL(14, 2), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'NGN' },
      order_id: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'orders', key: 'id' }, onDelete: 'RESTRICT' },
      refund_id: { type: Sequelize.INTEGER, allowNull: true },
      payout_id: { type: Sequelize.INTEGER, allowNull: true },
      available_at: { type: Sequelize.DATE, allowNull: false },
      description: { type: Sequelize.STRING(500), allowNull: true },
      created_by: { type: Sequelize.INTEGER, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('vendor_ledger_entries', ['vendor_id', 'available_at'], { name: 'vle_vendor_available_idx' });
    await queryInterface.addIndex('vendor_ledger_entries', ['order_id'], { unique: true, where: { type: 'sale' }, name: 'vle_one_sale_per_order_uq' });
    await queryInterface.addIndex('vendor_ledger_entries', ['refund_id'], { unique: true, where: { type: 'refund' }, name: 'vle_one_entry_per_refund_uq' });
    await queryInterface.addIndex('vendor_ledger_entries', ['payout_id', 'type'], { unique: true, name: 'vle_payout_type_uq' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('vendor_ledger_entries');
  },
};
