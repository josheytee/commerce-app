'use strict';

const {
  addForeignKeyIfMissing,
  dropForeignKeyIfExists,
} = require('../migration-helpers');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Some databases got this table outside migrations. Skip rather than fail;
    // 20261217000001-money-flow-schema reconciles its enum and nullability.
    const [[existing]] = await queryInterface.sequelize.query(
      "SELECT to_regclass('public.service_bookings') AS t",
    );
    if (existing && existing.t) return;

    const { DataTypes } = Sequelize;

    // ------------------------------------------------------------
    // Enum Type Registration
    // ------------------------------------------------------------
    await queryInterface.sequelize.query(`
      DO $$ BEGIN
        CREATE TYPE "enum_booking_status" AS ENUM ('pending', 'confirmed', 'rescheduled', 'completed', 'cancelled', 'held', 'in_progress', 'no_show');
      EXCEPTION WHEN duplicate_object THEN null; END $$
    `);

    // ------------------------------------------------------------
    // Table Setup
    // ------------------------------------------------------------
    await queryInterface.createTable('service_bookings', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      status: {
        type: '"enum_booking_status"',
        allowNull: false,
        defaultValue: 'pending',
      },
      scheduled_start_at: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      scheduled_end_at: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      provider_notes: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      metadata: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    // ------------------------------------------------------------
    // Index Definitions
    // ------------------------------------------------------------
    await queryInterface.addIndex('service_bookings', ['status'], {
      name: 'sb_status_idx',
    });
    await queryInterface.addIndex(
      'service_bookings',
      ['scheduled_start_at', 'scheduled_end_at'],
      { name: 'sb_schedule_range_idx' },
    );
    // order_items (2024) couldn't reference this table yet.
    await addForeignKeyIfMissing(queryInterface, {
      table: 'order_items', column: 'service_booking_id', references: 'service_bookings',
    });
  },

  async down(queryInterface) {
    await dropForeignKeyIfExists(queryInterface, { table: 'order_items', column: 'service_booking_id' });
    await queryInterface.dropTable('service_bookings');
    await queryInterface.sequelize.query(
      `DROP TYPE IF EXISTS "enum_booking_status"`,
    );
  },
};
