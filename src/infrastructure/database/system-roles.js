'use strict';

/**
 * The roles and permissions the API needs, in every environment (not demo
 * data). Provisioned by migrations through provisionSystemRoles(), so a
 * freshly migrated database can onboard vendors without any seeder.
 *
 * - Role ids are fixed: the API treats role 10 (vendor_owner) as the owner of
 *   a vendor (OWNER_ROLE_ID in permissions.guard.ts).
 * - Permission names are what routes check with @Permissions(...)
 *   (permission-names.spec.ts keeps the two in step).
 * - To add a role or permission: add it here AND add a migration that calls
 *   provisionSystemRoles() again; the migrated-schema tests fail otherwise.
 */

const OWNER_ROLE_ID = 10;

const ROLES = [
  { id: 4, name: 'super_admin', description: 'Super Administrator with full system access across all vendors and stores' },
  { id: 2, name: 'platform_manager', description: 'Platform Manager - manages overall platform operations, vendors, and disputes' },
  { id: 3, name: 'support_agent', description: 'Customer Support Agent - handles customer inquiries and disputes' },
  { id: 10, name: 'vendor_owner', description: 'Vendor Owner - full control over their vendor account and stores' },
  { id: 11, name: 'vendor_admin', description: 'Vendor Admin - manages vendor operations, staff, and stores' },
  { id: 12, name: 'vendor_manager', description: 'Vendor Manager - oversees multiple stores under a vendor' },
  { id: 20, name: 'store_owner', description: 'Store Owner - full control over a specific store' },
  { id: 21, name: 'store_manager', description: 'Store Manager - manages daily store operations' },
  { id: 22, name: 'store_staff', description: 'Store Staff - assists with store operations' },
  { id: 30, name: 'inventory_manager', description: 'Inventory Manager - manages product inventory and stock levels' },
  { id: 31, name: 'order_processor', description: 'Order Processor - processes and fulfills orders' },
  { id: 32, name: 'shipping_coordinator', description: 'Shipping Coordinator - manages shipping and deliveries' },
  { id: 40, name: 'marketing_manager', description: 'Marketing Manager - manages promotions and campaigns' },
  { id: 41, name: 'seo_specialist', description: 'SEO Specialist - optimizes product listings for search' },
  { id: 42, name: 'social_media_manager', description: 'Social Media Manager - handles social media presence' },
  { id: 50, name: 'customer_support', description: 'Customer Support - handles customer inquiries and issues' },
  { id: 51, name: 'dispute_resolver', description: 'Dispute Resolver - handles customer-vendor disputes' },
  { id: 60, name: 'finance_manager', description: 'Finance Manager - manages vendor payouts and platform finances' },
  { id: 61, name: 'payout_specialist', description: 'Payout Specialist - processes vendor payouts' },
  { id: 70, name: 'customer', description: 'Customer - regular platform customer' },
  { id: 71, name: 'premium_customer', description: 'Premium Customer - loyalty program member with benefits' },
  { id: 80, name: 'church_admin', description: 'Church Administrator - manages church-related activities' },
  { id: 81, name: 'church_member', description: 'Church Member - basic church member access' },
];

// Owners pass every check without grants; staff need these per membership.
const PERMISSIONS = [
  { id: 1, name: 'vendor:view', description: 'View the vendor profile and settings' },
  { id: 2, name: 'vendor:create', description: 'Create a vendor' },
  { id: 3, name: 'store:view', description: 'View stores, store hours and booking settings' },
  { id: 4, name: 'store:create', description: 'Create stores' },
  { id: 5, name: 'store:update', description: 'Edit stores, store hours and booking settings' },
  { id: 6, name: 'store:delete', description: 'Delete stores' },
  { id: 7, name: 'section:create', description: 'Create store sections' },
  { id: 8, name: 'product:view', description: 'View products and inventory' },
  { id: 9, name: 'product:create', description: 'Create products' },
  { id: 10, name: 'product:update', description: 'Edit products, variants and stock' },
  { id: 11, name: 'product:delete', description: 'Delete products' },
  { id: 12, name: 'order:view', description: 'View orders, bookings and deliveries' },
  { id: 13, name: 'order:update', description: 'Process, ship, deliver and check in orders and bookings' },
  { id: 14, name: 'order:cancel', description: 'Cancel orders (refunds the customer)' },
  { id: 15, name: 'finance:view', description: 'View earnings, payouts and finance reports' },
  { id: 16, name: 'view-roles', description: 'View roles' },
  { id: 17, name: 'create-role', description: 'Create roles' },
  { id: 18, name: 'vendor:documents', description: 'See and send the business verification documents' },
];

// Default grants for vendor members, by role name.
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

/**
 * Inserts the roles and permissions that are missing. Never changes or
 * deletes existing rows. Refuses to continue if role 10 exists under another
 * name, since the API would then treat that role as vendor owner.
 */
async function provisionSystemRoles(queryInterface, { log = console.log } = {}) {
  const q = (sql, replacements) =>
    queryInterface.sequelize.query(sql, { replacements, type: 'SELECT' });

  const [owner] = await q('SELECT name FROM roles WHERE id = :id', { id: OWNER_ROLE_ID });
  if (owner && owner.name !== 'vendor_owner') {
    throw new Error(
      `Role ${OWNER_ROLE_ID} is named "${owner.name}", but the API treats role ${OWNER_ROLE_ID} as vendor_owner. ` +
        'Fix that role (rename it, or move its members) before migrating.',
    );
  }

  let roles = 0;
  for (const r of ROLES) {
    const [, count] = await queryInterface.sequelize.query(
      `INSERT INTO roles (id, name, description, created_at, updated_at)
       SELECT :id, :name, :description, NOW(), NOW()
       WHERE NOT EXISTS (SELECT 1 FROM roles WHERE id = :id OR name = :name)`,
      { replacements: r },
    );
    roles += count ?? 0;
  }
  await queryInterface.sequelize.query(
    "SELECT setval('roles_id_seq', GREATEST((SELECT COALESCE(MAX(id), 1) FROM roles), 1))",
  );

  let permissions = 0;
  for (const p of PERMISSIONS) {
    // The id is kept when free; otherwise the sequence picks one (only the
    // name matters to the API).
    const [, count] = await queryInterface.sequelize.query(
      `INSERT INTO permissions (id, name, description, created_at, updated_at)
       SELECT CASE WHEN EXISTS (SELECT 1 FROM permissions WHERE id = :id)
                   THEN nextval('permissions_id_seq') ELSE :id END,
              :name, :description, NOW(), NOW()
       WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE name = :name)`,
      { replacements: p },
    );
    permissions += count ?? 0;
    await queryInterface.sequelize.query(
      "SELECT setval('permissions_id_seq', GREATEST((SELECT COALESCE(MAX(id), 1) FROM permissions), 1))",
    );
  }

  const [check] = await q('SELECT name FROM roles WHERE id = :id', { id: OWNER_ROLE_ID });
  if (!check || check.name !== 'vendor_owner') {
    throw new Error(`Role ${OWNER_ROLE_ID} (vendor_owner) could not be provisioned: a role named vendor_owner exists under another id.`);
  }
  log(`[system-roles] added ${roles} role(s) and ${permissions} permission(s); existing ones kept`);
}

module.exports = { OWNER_ROLE_ID, ROLES, PERMISSIONS, ROLE_PERMISSIONS, provisionSystemRoles };
