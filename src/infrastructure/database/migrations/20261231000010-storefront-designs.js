'use strict';

/**
 * Storefront design: each business's look and homepage, as checked JSON
 * (src/modules/vendor/storefront-design/design-schema.ts), never CSS or HTML.
 *
 * - storefront_designs: one row per business. `draft` is what the vendor is
 *   editing; `published` (null until the first publish) is the only design
 *   customers ever see. A business without a row looks exactly as before.
 * - storefront_design_versions: every publish, kept, so a vendor can bring
 *   back an earlier look (restore copies it into the draft; publishing is
 *   always a separate, explicit step).
 * - media.type gains 'storefront_image' (hero, banners, favicon, share image).
 *
 * down() drops the tables. Postgres can't drop an enum value, so
 * 'storefront_image' stays (unused) after a rollback.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const ref = (table, onDelete) => ({
      references: { model: table, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });

    await q(
      `ALTER TYPE "enum_media_type" ADD VALUE IF NOT EXISTS 'storefront_image'`,
    );

    await queryInterface.createTable('storefront_designs', {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        ...ref('vendors', 'CASCADE'),
      },
      draft: { type: Sequelize.JSONB, allowNull: false },
      draft_updated_at: { type: Sequelize.DATE, allowNull: false },
      draft_updated_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        ...ref('users', 'SET NULL'),
      },
      published: { type: Sequelize.JSONB, allowNull: true },
      published_version: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      published_at: { type: Sequelize.DATE, allowNull: true },
      published_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        ...ref('users', 'SET NULL'),
      },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('storefront_designs', ['vendor_id'], {
      unique: true,
      name: 'storefront_designs_vendor_unique',
    });

    await queryInterface.createTable('storefront_design_versions', {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        ...ref('vendors', 'CASCADE'),
      },
      version: { type: Sequelize.INTEGER, allowNull: false },
      settings: { type: Sequelize.JSONB, allowNull: false },
      schema_version: { type: Sequelize.INTEGER, allowNull: false },
      restored_from: { type: Sequelize.INTEGER, allowNull: true },
      published_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        ...ref('users', 'SET NULL'),
      },
      published_at: { type: Sequelize.DATE, allowNull: false },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex(
      'storefront_design_versions',
      ['vendor_id', 'version'],
      {
        unique: true,
        name: 'storefront_design_versions_unique',
      },
    );
    await q(
      `ALTER TABLE "storefront_designs" ADD CONSTRAINT "storefront_designs_version_chk" CHECK ("published_version" >= 0
         AND ("published" IS NULL) = ("published_version" = 0))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable('storefront_design_versions');
    await queryInterface.dropTable('storefront_designs');
  },
};
