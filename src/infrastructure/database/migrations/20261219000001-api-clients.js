'use strict';

/** API clients (headless): platform and vendor applications with keys. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('api_clients')) return;
    await queryInterface.createTable('api_clients', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: Sequelize.STRING(100), allowNull: false },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'vendors', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      publishable_key: { type: Sequelize.STRING(64), allowNull: false },
      secret_key_hash: { type: Sequelize.STRING(64), allowNull: false },
      secret_key_hint: { type: Sequelize.STRING(8), allowNull: false },
      allowed_origins: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
      rate_limit_per_minute: { type: Sequelize.INTEGER, allowNull: true },
      created_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      last_used_at: { type: Sequelize.DATE, allowNull: true },
      revoked_at: { type: Sequelize.DATE, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('api_clients', ['publishable_key'], { unique: true, name: 'api_clients_publishable_key_uq' });
    await queryInterface.addIndex('api_clients', ['secret_key_hash'], { unique: true, name: 'api_clients_secret_key_hash_uq' });
    await queryInterface.addIndex('api_clients', ['vendor_id'], { name: 'api_clients_vendor_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('api_clients');
  },
};
