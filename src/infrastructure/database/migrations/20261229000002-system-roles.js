'use strict';

/**
 * P0-4: the roles and permissions the API needs come from a migration, not
 * from seeders, so a freshly migrated (production) database can onboard
 * vendors. Inserts only what is missing (see ../system-roles.js); refuses to
 * run if role 10 is not vendor_owner. Idempotent.
 *
 * down() is a no-op: these rows are referenced by memberships.
 */
const { provisionSystemRoles } = require('../system-roles');

module.exports = {
  async up(queryInterface) {
    await provisionSystemRoles(queryInterface);
  },
  async down() {},
};
