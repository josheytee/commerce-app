'use strict';

/**
 * Platform review of vendors, stores and products:
 * - products: taken down by staff (removed_*), and the vendor asking for
 *   another look after fixing it (review_requested_at)
 * - stores.verified_at: when staff verified the store (is_verified exists)
 * - product_reports: shoppers reporting a product
 * - vendor_documents: KYC files vendors upload for verification (private)
 * Idempotent: safe on databases that already have some of it.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const addColumns = async (table, columns) => {
      const existing = await queryInterface.describeTable(table);
      for (const [name, spec] of Object.entries(columns)) {
        if (!existing[name]) await queryInterface.addColumn(table, name, spec);
      }
    };

    await addColumns('products', {
      removed_at: { type: Sequelize.DATE, allowNull: true },
      removed_reason: { type: Sequelize.TEXT, allowNull: true },
      removed_by: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
      review_requested_at: { type: Sequelize.DATE, allowNull: true },
    });
    await addColumns('stores', {
      verified_at: { type: Sequelize.DATE, allowNull: true },
    });

    const tables = await queryInterface.showAllTables();

    if (!tables.includes('product_reports')) {
      await queryInterface.createTable('product_reports', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        product_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'products', key: 'id' },
          onDelete: 'CASCADE',
        },
        user_id: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onDelete: 'SET NULL',
        },
        reason: { type: Sequelize.STRING(32), allowNull: false },
        details: { type: Sequelize.TEXT, allowNull: true },
        // open → actioned (product taken down) or dismissed
        status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'open' },
        resolved_by: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
        resolved_at: { type: Sequelize.DATE, allowNull: true },
        resolution_note: { type: Sequelize.TEXT, allowNull: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
      await queryInterface.addIndex('product_reports', ['product_id', 'status'], { name: 'product_reports_product_status_idx' });
      // One open report per person per product
      await queryInterface.sequelize.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS product_reports_open_user_uq ON product_reports (product_id, user_id) WHERE status = 'open'`,
      );
    }

    if (!tables.includes('vendor_documents')) {
      await queryInterface.createTable('vendor_documents', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        vendor_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'vendors', key: 'id' },
          onDelete: 'CASCADE',
        },
        type: { type: Sequelize.STRING(40), allowNull: false },
        // Where the file is in private storage; never a public URL
        file_key: { type: Sequelize.STRING(255), allowNull: false },
        file_name: { type: Sequelize.STRING(255), allowNull: true },
        mime_type: { type: Sequelize.STRING(64), allowNull: false },
        size: { type: Sequelize.INTEGER, allowNull: false },
        // submitted → accepted or rejected
        status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'submitted' },
        review_note: { type: Sequelize.TEXT, allowNull: true },
        reviewed_by: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
        reviewed_at: { type: Sequelize.DATE, allowNull: true },
        uploaded_by: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        deleted_at: { type: Sequelize.DATE, allowNull: true },
      });
      await queryInterface.addIndex('vendor_documents', ['vendor_id'], { name: 'vendor_documents_vendor_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('vendor_documents').catch(() => {});
    await queryInterface.dropTable('product_reports').catch(() => {});
    for (const c of ['removed_at', 'removed_reason', 'removed_by', 'review_requested_at']) {
      await queryInterface.removeColumn('products', c).catch(() => {});
    }
    await queryInterface.removeColumn('stores', 'verified_at').catch(() => {});
  },
};
