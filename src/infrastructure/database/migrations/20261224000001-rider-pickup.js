'use strict';

/**
 * Rider pickup at the store: the vendor marks the parcel ready, and the
 * pickup is recorded either by the rider (with a code the vendor gives them)
 * or by the vendor handing it over.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('shipments');
    const add = async (name, spec) => {
      if (!cols[name]) await queryInterface.addColumn('shipments', name, spec);
    };
    await add('ready_at', { type: Sequelize.DATE, allowNull: true });
    await add('pickup_code', { type: Sequelize.STRING(6), allowNull: true });
    await add('pickup_code_attempts', { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 });
    await add('picked_up_by', { type: Sequelize.STRING(10), allowNull: true });
  },

  async down(queryInterface) {
    for (const c of ['picked_up_by', 'pickup_code_attempts', 'pickup_code', 'ready_at']) {
      await queryInterface.removeColumn('shipments', c);
    }
  },
};
