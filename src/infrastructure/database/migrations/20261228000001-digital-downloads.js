'use strict';

/**
 * Digital downloads and payment problems:
 * - digital_files: the files a buyer of a digital variant downloads. Kept in
 *   private storage (never at a public URL).
 * - digital_download_links: short-lived links made when a buyer clicks
 *   Download. Only a hash of the token is stored.
 * - payment_events: resolved_at / resolved_by / resolution_note, for staff
 *   closing a payment problem they have dealt with (e.g. refunded).
 * Idempotent.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    const now = { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') };

    if (!tables.includes('digital_files')) {
      await queryInterface.createTable('digital_files', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        vendor_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'vendors', key: 'id' },
          onDelete: 'CASCADE',
        },
        product_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'products', key: 'id' },
          onDelete: 'CASCADE',
        },
        variant_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'product_variants', key: 'id' },
          onDelete: 'CASCADE',
        },
        storage_key: { type: Sequelize.STRING(255), allowNull: false },
        file_name: { type: Sequelize.STRING(255), allowNull: false },
        mime_type: { type: Sequelize.STRING(120), allowNull: false },
        size_bytes: { type: Sequelize.BIGINT, allowNull: false },
        created_at: now,
        updated_at: now,
      });
      await queryInterface.addIndex('digital_files', ['variant_id'], { name: 'digital_files_variant_idx' });
      await queryInterface.addIndex('digital_files', ['product_id'], { name: 'digital_files_product_idx' });
    }

    if (!tables.includes('digital_download_links')) {
      await queryInterface.createTable('digital_download_links', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        token_hash: { type: Sequelize.STRING(64), allowNull: false, unique: true },
        delivery_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'digital_deliveries', key: 'id' },
          onDelete: 'CASCADE',
        },
        file_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'digital_files', key: 'id' },
          onDelete: 'CASCADE',
        },
        customer_id: { type: Sequelize.INTEGER, allowNull: false },
        expires_at: { type: Sequelize.DATE, allowNull: false },
        created_at: now,
      });
      await queryInterface.addIndex('digital_download_links', ['expires_at'], {
        name: 'digital_download_links_expires_idx',
      });
    }

    const events = await queryInterface.describeTable('payment_events');
    if (!events.resolved_at) {
      await queryInterface.addColumn('payment_events', 'resolved_at', { type: Sequelize.DATE });
    }
    if (!events.resolved_by) {
      await queryInterface.addColumn('payment_events', 'resolved_by', { type: Sequelize.INTEGER });
    }
    if (!events.resolution_note) {
      await queryInterface.addColumn('payment_events', 'resolution_note', { type: Sequelize.STRING(500) });
    }
  },

  async down(queryInterface) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('digital_download_links')) await queryInterface.dropTable('digital_download_links');
    if (tables.includes('digital_files')) await queryInterface.dropTable('digital_files');
    const events = await queryInterface.describeTable('payment_events');
    for (const column of ['resolved_at', 'resolved_by', 'resolution_note']) {
      if (events[column]) await queryInterface.removeColumn('payment_events', column);
    }
  },
};
