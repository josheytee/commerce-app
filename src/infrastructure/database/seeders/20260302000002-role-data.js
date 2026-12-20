'use strict';

// Roles data for Multi-Vendor E-Commerce Platform
const roles = [
  // System Level Roles
  {
    id: 4,
    name: 'super_admin',
    description:
      'Super Administrator with full system access across all vendors and stores',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 2,
    name: 'platform_manager',
    description:
      'Platform Manager - manages overall platform operations, vendors, and disputes',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 3,
    name: 'support_agent',
    description:
      'Customer Support Agent - handles customer inquiries and disputes',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Vendor Level Roles
  {
    id: 10,
    name: 'vendor_owner',
    description:
      'Vendor Owner - full control over their vendor account and stores',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 11,
    name: 'vendor_admin',
    description: 'Vendor Admin - manages vendor operations, staff, and stores',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 12,
    name: 'vendor_manager',
    description: 'Vendor Manager - oversees multiple stores under a vendor',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Store Level Roles
  {
    id: 20,
    name: 'store_owner',
    description: 'Store Owner - full control over a specific store',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 21,
    name: 'store_manager',
    description: 'Store Manager - manages daily store operations',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 22,
    name: 'store_staff',
    description: 'Store Staff - assists with store operations',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Operations Roles
  {
    id: 30,
    name: 'inventory_manager',
    description:
      'Inventory Manager - manages product inventory and stock levels',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 31,
    name: 'order_processor',
    description: 'Order Processor - processes and fulfills orders',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 32,
    name: 'shipping_coordinator',
    description: 'Shipping Coordinator - manages shipping and deliveries',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Marketing Roles
  {
    id: 40,
    name: 'marketing_manager',
    description: 'Marketing Manager - manages promotions and campaigns',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 41,
    name: 'seo_specialist',
    description: 'SEO Specialist - optimizes product listings for search',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 42,
    name: 'social_media_manager',
    description: 'Social Media Manager - handles social media presence',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Customer Support Roles
  {
    id: 50,
    name: 'customer_support',
    description: 'Customer Support - handles customer inquiries and issues',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 51,
    name: 'dispute_resolver',
    description: 'Dispute Resolver - handles customer-vendor disputes',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Financial Roles
  {
    id: 60,
    name: 'finance_manager',
    description:
      'Finance Manager - manages vendor payouts and platform finances',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 61,
    name: 'payout_specialist',
    description: 'Payout Specialist - processes vendor payouts',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Customer Roles
  {
    id: 70,
    name: 'customer',
    description: 'Customer - regular platform customer',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 71,
    name: 'premium_customer',
    description: 'Premium Customer - loyalty program member with benefits',
    created_at: new Date(),
    updated_at: new Date(),
  },

  // Church/Organization Specific (if applicable)
  {
    id: 80,
    name: 'church_admin',
    description: 'Church Administrator - manages church-related activities',
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 81,
    name: 'church_member',
    description: 'Church Member - basic church member access',
    created_at: new Date(),
    updated_at: new Date(),
  },
];

// Permissions are the names the API checks with @Permissions(...). A route
// that needs a name not listed here can only be used by vendor owners.
// Staff get them per membership (user_vendor_role_permissions); see
// 20260302043003-member-permissions-data.js for the defaults by role.
const permission = (id, name, description) => ({
  id,
  name,
  description,
  created_at: new Date(),
  updated_at: new Date(),
});

const permissions = [
  permission(1, 'vendor:view', 'View the vendor profile and settings'),
  permission(2, 'vendor:create', 'Create a vendor'),
  permission(3, 'store:view', 'View stores, store hours and booking settings'),
  permission(4, 'store:create', 'Create stores'),
  permission(5, 'store:update', 'Edit stores, store hours and booking settings'),
  permission(6, 'store:delete', 'Delete stores'),
  permission(7, 'section:create', 'Create store sections'),
  permission(8, 'product:view', 'View products and inventory'),
  permission(9, 'product:create', 'Create products'),
  permission(10, 'product:update', 'Edit products, variants and stock'),
  permission(11, 'product:delete', 'Delete products'),
  permission(12, 'order:view', 'View orders, bookings and deliveries'),
  permission(13, 'order:update', 'Process, ship, deliver and check in orders and bookings'),
  permission(14, 'order:cancel', 'Cancel orders (refunds the customer)'),
  permission(15, 'finance:view', 'View earnings, payouts and finance reports'),
  permission(16, 'view-roles', 'View roles'),
  permission(17, 'create-role', 'Create roles'),
  // Not granted to any staff role by default: owners only unless they delegate it
  permission(18, 'vendor:documents', 'See and send the business verification documents'),
];

module.exports = {
  async up(queryInterface, Sequelize) {
    // Insert roles
    await queryInterface.bulkInsert('roles', roles, { ignoreDuplicates: true });
    console.log(`✅ Roles: ${roles.length} (existing ones kept)`);

    // Insert permissions
    await queryInterface.bulkInsert('permissions', permissions, { ignoreDuplicates: true });
    console.log(`✅ Permissions: ${permissions.length} (existing ones kept)`);

    // Reset sequences
    await queryInterface.sequelize.query(
      `SELECT setval('roles_id_seq', (SELECT MAX(id) FROM roles));`,
    );
    await queryInterface.sequelize.query(
      `SELECT setval('permissions_id_seq', (SELECT MAX(id) FROM permissions));`,
    );
  },

  async down(queryInterface, Sequelize) {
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
