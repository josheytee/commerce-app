'use strict';

/**
 * Sections as collections: a product can be in several of its store's
 * sections, in an order the vendor sets.
 *
 * - sections: show_on_cards (label on product cards; off by default so
 *   existing category sections don't label every card) and
 *   show_on_storefront (a block on the vendor page; on by default, as
 *   sections already show there).
 * - section_products: one row per (section, product) with a position.
 *   Unique per pair; removing a row never touches the product.
 * - Triggers:
 *   - section_products_same_store: a product and a section must be in the
 *     same store (so also the same business). Enforced in the database so
 *     no code path can cross businesses.
 *   - products_main_section: a product's main section (products.section_id)
 *     is always one of its sections; added at the end when it's set.
 * - Backfill: every product's main section becomes a membership, in the
 *   order products were created.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const cols = await queryInterface.describeTable('sections');
    if (!cols.show_on_cards) {
      await queryInterface.addColumn('sections', 'show_on_cards', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
    if (!cols.show_on_storefront) {
      await queryInterface.addColumn('sections', 'show_on_storefront', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      });
    }

    await queryInterface.createTable('section_products', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      section_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'sections', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      product_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'products', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      sort_order: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });
    await queryInterface.addIndex('section_products', ['section_id', 'product_id'], {
      name: 'section_products_unique',
      unique: true,
    });
    await queryInterface.addIndex('section_products', ['product_id'], { name: 'section_products_product_idx' });
    await queryInterface.addIndex('section_products', ['section_id', 'sort_order', 'product_id'], {
      name: 'section_products_order_idx',
    });

    await q(`
      CREATE OR REPLACE FUNCTION section_products_same_store() RETURNS trigger AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM sections s JOIN products p ON p.id = NEW.product_id
           WHERE s.id = NEW.section_id AND s.store_id = p.store_id
        ) THEN
          RAISE EXCEPTION 'section % and product % are not in the same store', NEW.section_id, NEW.product_id
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
    `);
    await q(`
      CREATE TRIGGER section_products_same_store
      BEFORE INSERT OR UPDATE OF section_id, product_id ON section_products
      FOR EACH ROW EXECUTE FUNCTION section_products_same_store();
    `);

    // The main section is always a membership (only when it is in the product's store).
    await q(`
      CREATE OR REPLACE FUNCTION products_main_section() RETURNS trigger AS $$
      BEGIN
        INSERT INTO section_products (section_id, product_id, sort_order, created_at, updated_at)
        SELECT s.id, NEW.id,
               COALESCE((SELECT MAX(sp.sort_order) FROM section_products sp WHERE sp.section_id = s.id), 0) + 1,
               NOW(), NOW()
          FROM sections s
         WHERE s.id = NEW.section_id AND s.store_id = NEW.store_id
        ON CONFLICT (section_id, product_id) DO NOTHING;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
    `);
    await q(`
      CREATE TRIGGER products_main_section
      AFTER INSERT OR UPDATE OF section_id, store_id ON products
      FOR EACH ROW WHEN (NEW.section_id IS NOT NULL)
      EXECUTE FUNCTION products_main_section();
    `);

    await q(`
      INSERT INTO section_products (section_id, product_id, sort_order, created_at, updated_at)
      SELECT p.section_id, p.id,
             ROW_NUMBER() OVER (PARTITION BY p.section_id ORDER BY p.created_at, p.id),
             NOW(), NOW()
        FROM products p
        JOIN sections s ON s.id = p.section_id AND s.store_id = p.store_id
      ON CONFLICT (section_id, product_id) DO NOTHING;
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q('DROP TRIGGER IF EXISTS products_main_section ON products');
    await q('DROP FUNCTION IF EXISTS products_main_section()');
    await q('DROP TRIGGER IF EXISTS section_products_same_store ON section_products');
    await q('DROP FUNCTION IF EXISTS section_products_same_store()');
    await queryInterface.dropTable('section_products');
    await queryInterface.removeColumn('sections', 'show_on_storefront');
    await queryInterface.removeColumn('sections', 'show_on_cards');
  },
};
