'use strict';

/** Outbox of emails (and later other channels) to send, with retries. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('notifications')) return;
    await queryInterface.createTable('notifications', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      channel: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'email' },
      recipient: { type: Sequelize.STRING(320), allowNull: false },
      template: { type: Sequelize.STRING(60), allowNull: false },
      data: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'pending' },
      attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      next_attempt_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      last_error: { type: Sequelize.STRING(500), allowNull: true },
      sent_at: { type: Sequelize.DATE, allowNull: true },
      dedupe_key: { type: Sequelize.STRING(150), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('notifications', ['status', 'next_attempt_at'], { name: 'notifications_due_idx' });
    await queryInterface.addIndex('notifications', ['dedupe_key'], { unique: true, name: 'notifications_dedupe_uq' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('notifications');
  },
};
