'use strict';

/** Vendor payout requests, at most one open (requested/processing) per vendor. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('vendor_payouts')) return;
    await queryInterface.createTable('vendor_payouts', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'vendors', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      amount: { type: Sequelize.DECIMAL(14, 2), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'NGN' },
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'requested' },
      reference: { type: Sequelize.STRING(64), allowNull: false, unique: true },
      bank_code: { type: Sequelize.STRING(20), allowNull: false },
      bank_name: { type: Sequelize.STRING(150), allowNull: false },
      account_number: { type: Sequelize.STRING(20), allowNull: false },
      account_name: { type: Sequelize.STRING(200), allowNull: false },
      requested_by: { type: Sequelize.INTEGER, allowNull: false },
      reviewed_by: { type: Sequelize.INTEGER, allowNull: true },
      reviewed_at: { type: Sequelize.DATE, allowNull: true },
      rejection_reason: { type: Sequelize.STRING(500), allowNull: true },
      transfer_id: { type: Sequelize.STRING(40), allowNull: true },
      failure_reason: { type: Sequelize.STRING(500), allowNull: true },
      paid_at: { type: Sequelize.DATE, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('vendor_payouts', ['vendor_id', 'created_at'], { name: 'vendor_payouts_vendor_idx' });
    await queryInterface.addIndex('vendor_payouts', ['status'], { name: 'vendor_payouts_status_idx' });
    await queryInterface.addIndex('vendor_payouts', ['vendor_id'], {
      unique: true,
      where: { status: ['requested', 'processing'] },
      name: 'vendor_payouts_one_open_uq',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('vendor_payouts');
  },
};
