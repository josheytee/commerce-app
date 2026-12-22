'use strict';

/** Customers' saved products (the storefront's wishlist). */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('wishlist_items')) return;
    await queryInterface.createTable('wishlist_items', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      customer_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'customers', key: 'id' },
        onDelete: 'CASCADE',
      },
      product_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'products', key: 'id' },
        onDelete: 'CASCADE',
      },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('wishlist_items', ['customer_id', 'product_id'], {
      unique: true,
      name: 'wishlist_items_customer_product_uq',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('wishlist_items').catch(() => {});
  },
};
