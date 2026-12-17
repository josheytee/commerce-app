'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable('carts', {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
      },
      customer_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: {
          model: 'customers',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      status: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      session_token: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      expires_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    // checkout_sessions ran first and couldn't reference carts yet.
    await queryInterface.sequelize.query(`
      DO $$ BEGIN
        IF to_regclass('checkout_sessions') IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'checkout_sessions_cart_id_fkey'
        ) THEN
          ALTER TABLE checkout_sessions ADD CONSTRAINT checkout_sessions_cart_id_fkey
            FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE RESTRICT ON UPDATE CASCADE;
        END IF;
      END $$
    `);
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.query(
      'ALTER TABLE IF EXISTS checkout_sessions DROP CONSTRAINT IF EXISTS checkout_sessions_cart_id_fkey',
    );
    await queryInterface.dropTable('carts');
  },
};
