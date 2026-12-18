'use strict';

/** Password-reset links (hashed tokens). Creates the table, or brings an old one up to date. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('password_resets')) {
      await queryInterface.createTable('password_resets', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        user_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        token: { type: Sequelize.STRING(64), allowNull: false },
        expires_at: { type: Sequelize.DATE, allowNull: false },
        requested_ip: { type: Sequelize.STRING(45), allowNull: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    } else {
      // An older table may hold raw tokens: they are not hashes, so drop them.
      await queryInterface.sequelize.query('DELETE FROM password_resets');
      const columns = await queryInterface.describeTable('password_resets');
      if (!columns.requested_ip) {
        await queryInterface.addColumn('password_resets', 'requested_ip', { type: Sequelize.STRING(45), allowNull: true });
      }
      if (!columns.updated_at) {
        await queryInterface.addColumn('password_resets', 'updated_at', {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        });
      }
    }
    const [indexes] = await queryInterface.sequelize.query(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'password_resets'",
    );
    const names = indexes.map((i) => i.indexname);
    if (!names.includes('password_resets_token_uq')) {
      await queryInterface.addIndex('password_resets', ['token'], { unique: true, name: 'password_resets_token_uq' });
    }
    if (!names.includes('password_resets_user_idx')) {
      await queryInterface.addIndex('password_resets', ['user_id'], { name: 'password_resets_user_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('password_resets', 'password_resets_token_uq').catch(() => {});
    await queryInterface.removeIndex('password_resets', 'password_resets_user_idx').catch(() => {});
    await queryInterface.removeColumn('password_resets', 'requested_ip').catch(() => {});
  },
};
