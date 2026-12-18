'use strict';

// Default permissions for each vendor member, by role. Runs after the vendor
// seeder, which creates the memberships. Owners (vendors.user_id, or role 1)
// pass every check without grants; everyone else needs these rows.
// Safe to rerun: grants that already exist are left alone.

const ALL = [
  'vendor:view',
  'store:view', 'store:create', 'store:update', 'store:delete', 'section:create',
  'product:view', 'product:create', 'product:update', 'product:delete',
  'order:view', 'order:update', 'order:cancel',
  'finance:view',
  'view-roles', 'create-role',
];
const ORDERS = ['order:view', 'order:update'];

const ROLE_PERMISSIONS = {
  vendor_owner: ALL,
  vendor_admin: ALL,
  vendor_manager: ALL.filter((p) => !['store:delete', 'create-role'].includes(p)),
  store_owner: ALL.filter((p) => !['store:create', 'store:delete', 'create-role'].includes(p)),
  store_manager: [
    'vendor:view', 'store:view', 'store:update', 'section:create',
    'product:view', 'product:create', 'product:update',
    ...ORDERS, 'order:cancel',
  ],
  store_staff: ['store:view', 'product:view', ...ORDERS],
  inventory_manager: ['store:view', 'product:view', 'product:create', 'product:update'],
  order_processor: ['store:view', 'product:view', ...ORDERS],
  shipping_coordinator: ['store:view', ...ORDERS],
  customer_support: ['order:view'],
  dispute_resolver: ['order:view', 'order:cancel'],
  finance_manager: ['vendor:view', 'order:view', 'finance:view'],
  payout_specialist: ['finance:view'],
  marketing_manager: ['store:view', 'product:view', 'product:update'],
  seo_specialist: ['product:view', 'product:update'],
  social_media_manager: ['product:view'],
};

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
