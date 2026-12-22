'use strict';

// Roles and permissions now live in ../system-roles.js and are provisioned by
// migration 20261229000002-system-roles. This seeder only reruns that for
// databases built before it; it is safe in any environment.
const { provisionSystemRoles } = require('../system-roles');
const { isProductionTarget } = require('../demo-guard');

module.exports = {
  async up(queryInterface) {
    await provisionSystemRoles(queryInterface);
  },

  async down(queryInterface, Sequelize) {
    // Undoing deletes every role, permission and member grant: every
    // business loses its owner and staff access. Never in production.
    if (isProductionTarget()) {
      throw new Error(
        'role-data down() refused: it deletes all roles and permissions and is never run in production',
      );
    }
    // Delete in reverse order (due to foreign key constraints)
    await queryInterface.bulkDelete('user_vendor_role_permissions', null, {});
    console.log('✅ Member permission grants removed');

    await queryInterface.bulkDelete('permissions', null, {});
    console.log('✅ Permissions removed');

    await queryInterface.bulkDelete('roles', null, {});
    console.log('✅ Roles removed');

    // Reset sequences
    await queryInterface.sequelize.query(
      `ALTER SEQUENCE roles_id_seq RESTART WITH 1;`,
    );
    await queryInterface.sequelize.query(
      `ALTER SEQUENCE permissions_id_seq RESTART WITH 1;`,
    );
  },
};
