'use strict';

/**
 * Sessions remember the vendor of the API client used to sign in, so a
 * sign-in through a vendor's storefront works only there.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable('sessions');
    if (!columns.client_vendor_id) {
      await queryInterface.addColumn('sessions', 'client_vendor_id', {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable('sessions');
    if (columns.client_vendor_id) await queryInterface.removeColumn('sessions', 'client_vendor_id');
  },
};
