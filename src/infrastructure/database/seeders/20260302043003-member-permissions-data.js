'use strict';

// Default permissions for each vendor member, by role. Runs after the vendor
// seeder, which creates the memberships. Owners (vendors.user_id, or role 1)
// pass every check without grants; everyone else needs these rows.
// Safe to rerun: grants that already exist are left alone.

const { ROLE_PERMISSIONS } = require('../system-roles');

module.exports = {
  ROLE_PERMISSIONS,

  async up(queryInterface) {
    let granted = 0;
    for (const [role, names] of Object.entries(ROLE_PERMISSIONS)) {
      const [, count] = await queryInterface.sequelize.query(
        `INSERT INTO user_vendor_role_permissions
           (user_vendor_role_id, permission_id, created_at, updated_at)
         SELECT uvr.id, p.id, NOW(), NOW()
         FROM user_vendor_roles uvr
         JOIN roles r ON r.id = uvr.role_id AND r.name = :role
         JOIN permissions p ON p.name IN (:names)
         WHERE NOT EXISTS (
           SELECT 1 FROM user_vendor_role_permissions x
           WHERE x.user_vendor_role_id = uvr.id AND x.permission_id = p.id
         )`,
        { replacements: { role, names } },
      );
      granted += count ?? 0;
    }
    console.log(`✅ Granted ${granted} member permissions`);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM user_vendor_role_permissions uvrp
       USING user_vendor_roles uvr, roles r, permissions p
       WHERE uvrp.user_vendor_role_id = uvr.id AND r.id = uvr.role_id
         AND p.id = uvrp.permission_id
         AND (r.name, p.name) IN (SELECT * FROM UNNEST(ARRAY[:roles]::text[], ARRAY[:names]::text[]))`,
      {
        replacements: (() => {
          const roles = [], names = [];
          for (const [r, ns] of Object.entries(ROLE_PERMISSIONS)) for (const n of ns) { roles.push(r); names.push(n); }
          return { roles, names };
        })(),
      },
    );
    console.log('✅ Default member permissions removed');
  },
};
