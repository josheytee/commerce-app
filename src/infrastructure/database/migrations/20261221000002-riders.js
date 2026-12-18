'use strict';

/**
 * Riders as user accounts (platform fleet when vendor_id is null, else a
 * vendor's own), and the rider on each shipment. An old riders table (from
 * a .ts migration the CLI never ran) is brought up to date if present.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('riders')) {
      await queryInterface.createTable('riders', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        user_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        vendor_id: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'vendors', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        name: { type: Sequelize.STRING(120), allowNull: false },
        phone: { type: Sequelize.STRING(30), allowNull: true },
        status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'offline' },
        is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        current_lat: { type: Sequelize.DECIMAL(10, 7), allowNull: true },
        current_lng: { type: Sequelize.DECIMAL(10, 7), allowNull: true },
        location_updated_at: { type: Sequelize.DATE, allowNull: true },
        created_by: { type: Sequelize.INTEGER, allowNull: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    } else {
      const cols = await queryInterface.describeTable('riders');
      const add = async (name, spec) => {
        if (!cols[name]) await queryInterface.addColumn('riders', name, spec);
      };
      // Old rows have no account; they cannot log in, so they are removed.
      if (!cols.user_id) await queryInterface.sequelize.query('DELETE FROM riders');
      await add('user_id', { type: Sequelize.INTEGER, allowNull: false, references: { model: 'users', key: 'id' } });
      await add('vendor_id', { type: Sequelize.INTEGER, allowNull: true, references: { model: 'vendors', key: 'id' } });
      await add('is_active', { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true });
      await add('location_updated_at', { type: Sequelize.DATE, allowNull: true });
      await add('created_by', { type: Sequelize.INTEGER, allowNull: true });
      // The old enum column becomes a string, like the model.
      await queryInterface.sequelize.query(
        `ALTER TABLE riders ALTER COLUMN status DROP DEFAULT,
           ALTER COLUMN status TYPE varchar(20) USING COALESCE(status::text, 'offline'),
           ALTER COLUMN status SET DEFAULT 'offline',
           ALTER COLUMN status SET NOT NULL`,
      );
    }
    await queryInterface.sequelize.query('CREATE UNIQUE INDEX IF NOT EXISTS riders_user_uq ON riders (user_id)');
    await queryInterface.sequelize.query('CREATE INDEX IF NOT EXISTS riders_vendor_idx ON riders (vendor_id)');

    if (tables.includes('shipments')) {
      const cols = await queryInterface.describeTable('shipments');
      if (!cols.rider_id) {
        await queryInterface.addColumn('shipments', 'rider_id', {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'riders', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        });
      }
      for (const c of ['rider_assigned_at', 'rider_requested_at', 'picked_up_at']) {
        if (!cols[c]) await queryInterface.addColumn('shipments', c, { type: Sequelize.DATE, allowNull: true });
      }
      await queryInterface.sequelize.query('CREATE INDEX IF NOT EXISTS shipments_rider_idx ON shipments (rider_id)');
    }
  },

  async down(queryInterface) {
    for (const c of ['rider_id', 'rider_assigned_at', 'rider_requested_at', 'picked_up_at']) {
      await queryInterface.removeColumn('shipments', c).catch(() => {});
    }
  },
};
