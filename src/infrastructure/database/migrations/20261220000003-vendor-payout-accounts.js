'use strict';

/** One payout bank account per vendor. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('vendor_payout_accounts')) return;
    await queryInterface.createTable('vendor_payout_accounts', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        unique: true,
        references: { model: 'vendors', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      bank_code: { type: Sequelize.STRING(20), allowNull: false },
      bank_name: { type: Sequelize.STRING(150), allowNull: false },
      account_number: { type: Sequelize.STRING(20), allowNull: false },
      account_name: { type: Sequelize.STRING(200), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'NGN' },
      changed_at: { type: Sequelize.DATE, allowNull: false },
      changed_by: { type: Sequelize.INTEGER, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('vendor_payout_accounts');
  },
};
