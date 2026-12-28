'use strict';

/**
 * Custom shop domains (src/modules/vendor/domains).
 *
 * vendor_domains: a hostname a business connects to its shop.
 * - status: pending (waiting for the ownership TXT record) → verified (owner
 *   proven, waiting for DNS routing and HTTPS) → active (serves the shop);
 *   failed when the 72-hour checking window ends without that.
 * - Several businesses may *claim* a hostname, but only one can prove it:
 *   hostname is unique among verified rows (verified_at set), so an
 *   unverified claim never blocks the real owner.
 * - One primary domain per business (the canonical address once active).
 * - Soft-deleted (deleted_at) so the history stays readable.
 *
 * vendor_domain_events: what happened to each domain (added, checks,
 * verified, active, failed, primary, removed), for support and the vendor.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const ref = (table, onDelete) => ({
      references: { model: table, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });

    await queryInterface.createTable('vendor_domains', {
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
      hostname: { type: Sequelize.STRING(253), allowNull: false },
      status: {
        type: Sequelize.ENUM('pending', 'verified', 'active', 'failed'),
        allowNull: false,
        defaultValue: 'pending',
      },
      ssl_status: {
        type: Sequelize.ENUM('pending', 'active', 'failed'),
        allowNull: false,
        defaultValue: 'pending',
      },
      is_primary: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      verification_token: { type: Sequelize.STRING(64), allowNull: false },
      provider: { type: Sequelize.STRING(20), allowNull: false },
      provider_ref: { type: Sequelize.STRING(200), allowNull: true },
      provider_records: { type: Sequelize.JSONB, allowNull: true },
      failure_reason: { type: Sequelize.STRING(500), allowNull: true },
      verified_at: { type: Sequelize.DATE, allowNull: true },
      activated_at: { type: Sequelize.DATE, allowNull: true },
      last_checked_at: { type: Sequelize.DATE, allowNull: true },
      check_until: { type: Sequelize.DATE, allowNull: true },
      created_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        ...ref('users', 'SET NULL'),
      },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
      deleted_at: { type: Sequelize.DATE, allowNull: true },
    });
    await q(
      `CREATE UNIQUE INDEX vendor_domains_vendor_host_uq ON vendor_domains (vendor_id, hostname) WHERE deleted_at IS NULL`,
    );
    await q(
      `CREATE UNIQUE INDEX vendor_domains_verified_host_uq ON vendor_domains (hostname) WHERE verified_at IS NOT NULL AND deleted_at IS NULL`,
    );
    await q(
      `CREATE UNIQUE INDEX vendor_domains_primary_uq ON vendor_domains (vendor_id) WHERE is_primary = true AND deleted_at IS NULL`,
    );
    await queryInterface.addIndex('vendor_domains', ['hostname'], {
      name: 'vendor_domains_hostname_idx',
    });
    await queryInterface.addIndex('vendor_domains', ['status'], {
      name: 'vendor_domains_status_idx',
    });
    await q(
      `ALTER TABLE vendor_domains ADD CONSTRAINT vendor_domains_primary_active_chk CHECK (NOT is_primary OR status = 'active')`,
    );

    await queryInterface.createTable('vendor_domain_events', {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      domain_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        ...ref('vendor_domains', 'CASCADE'),
      },
      vendor_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        ...ref('vendors', 'CASCADE'),
      },
      type: { type: Sequelize.STRING(30), allowNull: false },
      message: { type: Sequelize.STRING(500), allowNull: true },
      data: { type: Sequelize.JSONB, allowNull: true },
      created_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        ...ref('users', 'SET NULL'),
      },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('vendor_domain_events', ['domain_id'], {
      name: 'vendor_domain_events_domain_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('vendor_domain_events');
    await queryInterface.dropTable('vendor_domains');
    await queryInterface.sequelize.query(
      'DROP TYPE IF EXISTS "enum_vendor_domains_status"',
    );
    await queryInterface.sequelize.query(
      'DROP TYPE IF EXISTS "enum_vendor_domains_ssl_status"',
    );
  },
};
