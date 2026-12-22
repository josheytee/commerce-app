'use strict';

/**
 * Permanent public links:
 * - Product slugs become unique across the site (the public address is
 *   /product/<slug> or /service/<slug>, with no store in it). Live products
 *   that share a slug keep it on the oldest; the others get "-<id>" added.
 *   Deleted products don't hold a slug.
 * - slug_redirects: a vendor, store or product's earlier slugs, so links
 *   shared before a rename keep working (the storefront redirects them).
 * - link_events: share clicks and visits that came from a shared link.
 *   No personal data: no user, IP or user agent.
 * Idempotent.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = queryInterface.sequelize;
    const tables = await queryInterface.showAllTables();

    // ---- Site-wide product slugs ----
    await q.query(`
      UPDATE products p SET slug = p.slug || '-' || p.id
      FROM (
        SELECT id, row_number() OVER (PARTITION BY slug ORDER BY id) AS n
        FROM products WHERE deleted_at IS NULL
      ) d
      WHERE d.id = p.id AND d.n > 1
    `);
    await q.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS products_slug_live_uq ON products (slug) WHERE deleted_at IS NULL',
    );

    // ---- Earlier slugs ----
    if (!tables.includes('slug_redirects')) {
      await queryInterface.createTable('slug_redirects', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        // vendor | store | product
        resource_type: { type: Sequelize.STRING(16), allowNull: false },
        old_slug: { type: Sequelize.STRING(255), allowNull: false },
        resource_id: { type: Sequelize.INTEGER, allowNull: false },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
    await q.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS slug_redirects_type_slug_uq ON slug_redirects (resource_type, old_slug)',
    );
    await q.query(
      'CREATE INDEX IF NOT EXISTS slug_redirects_resource_idx ON slug_redirects (resource_type, resource_id)',
    );

    // ---- Share and visit counts ----
    if (!tables.includes('link_events')) {
      await queryInterface.createTable('link_events', {
        id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true },
        // share (someone opened a share option) | visit (landed from a shared link)
        event: { type: Sequelize.STRING(16), allowNull: false },
        // vendor | store | product | service
        resource_type: { type: Sequelize.STRING(16), allowNull: false },
        resource_id: { type: Sequelize.INTEGER, allowNull: false },
        vendor_id: { type: Sequelize.INTEGER, allowNull: true },
        // whatsapp, facebook, x, telegram, copy, native... (shares only)
        platform: { type: Sequelize.STRING(32), allowNull: true },
        // Host only, e.g. l.instagram.com (visits only)
        referrer_host: { type: Sequelize.STRING(255), allowNull: true },
        utm_source: { type: Sequelize.STRING(100), allowNull: true },
        utm_medium: { type: Sequelize.STRING(100), allowNull: true },
        utm_campaign: { type: Sequelize.STRING(100), allowNull: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
    await q.query(
      'CREATE INDEX IF NOT EXISTS link_events_resource_idx ON link_events (resource_type, resource_id, created_at)',
    );
    await q.query('CREATE INDEX IF NOT EXISTS link_events_vendor_idx ON link_events (vendor_id, created_at)');
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS products_slug_live_uq');
    await queryInterface.dropTable('slug_redirects').catch(() => {});
    await queryInterface.dropTable('link_events').catch(() => {});
  },
};
