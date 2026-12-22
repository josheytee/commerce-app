'use strict';

/** Handover codes: proof from the customer that an order was received. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('orders');
    if (!cols.handover_code_hash) {
      await queryInterface.addColumn('orders', 'handover_code_hash', { type: Sequelize.STRING(64), allowNull: true });
    }
    if (!cols.handover_code_attempts) {
      await queryInterface.addColumn('orders', 'handover_code_attempts', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      });
    }
    if (!cols.handover_code_sent_at) {
      await queryInterface.addColumn('orders', 'handover_code_sent_at', { type: Sequelize.DATE, allowNull: true });
    }
  },

  async down(queryInterface) {
    for (const c of ['handover_code_hash', 'handover_code_attempts', 'handover_code_sent_at']) {
      await queryInterface.removeColumn('orders', c).catch(() => {});
    }
  },
};
