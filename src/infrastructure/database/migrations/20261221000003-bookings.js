'use strict';

/**
 * Service bookings: store opening hours and closures, each store's free
 * cancellation cutoff, each service's duration and capacity, and the hold
 * and check-in fields of a booking.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    const ts = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    };
    const storeRef = {
      type: Sequelize.INTEGER,
      allowNull: false,
      references: { model: 'stores', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    };
    if (!tables.includes('store_hours')) {
      await queryInterface.createTable('store_hours', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        store_id: storeRef,
        weekday: { type: Sequelize.SMALLINT, allowNull: false },
        opens_at: { type: Sequelize.TIME, allowNull: false },
        closes_at: { type: Sequelize.TIME, allowNull: false },
        ...ts,
      });
      await queryInterface.addIndex('store_hours', ['store_id', 'weekday'], { name: 'store_hours_store_day_idx' });
    }
    if (!tables.includes('store_closures')) {
      await queryInterface.createTable('store_closures', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        store_id: storeRef,
        date: { type: Sequelize.DATEONLY, allowNull: false },
        reason: { type: Sequelize.STRING(200), allowNull: true },
        ...ts,
      });
      await queryInterface.addIndex('store_closures', ['store_id', 'date'], { unique: true, name: 'store_closures_store_date_uq' });
    }

    const addIfMissing = async (table, name, spec) => {
      if (!(await queryInterface.showAllTables()).includes(table)) return;
      const cols = await queryInterface.describeTable(table);
      if (!cols[name]) await queryInterface.addColumn(table, name, spec);
    };
    await addIfMissing('stores', 'booking_cancel_cutoff_hours', { type: Sequelize.INTEGER, allowNull: false, defaultValue: 24 });
    await addIfMissing('product_variants', 'service_duration_minutes', { type: Sequelize.INTEGER, allowNull: true });
    await addIfMissing('product_variants', 'service_capacity', { type: Sequelize.INTEGER, allowNull: true, defaultValue: 1 });
    for (const c of ['held_until', 'checked_in_at', 'cancelled_at']) {
      await addIfMissing('service_bookings', c, { type: Sequelize.DATE, allowNull: true });
    }
    await addIfMissing('service_bookings', 'cancel_reason', { type: Sequelize.STRING(300), allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('store_closures').catch(() => {});
    await queryInterface.dropTable('store_hours').catch(() => {});
    for (const [t, c] of [
      ['stores', 'booking_cancel_cutoff_hours'],
      ['product_variants', 'service_duration_minutes'],
      ['product_variants', 'service_capacity'],
      ['service_bookings', 'held_until'],
      ['service_bookings', 'checked_in_at'],
      ['service_bookings', 'cancelled_at'],
      ['service_bookings', 'cancel_reason'],
    ]) {
      await queryInterface.removeColumn(t, c).catch(() => {});
    }
  },
};
