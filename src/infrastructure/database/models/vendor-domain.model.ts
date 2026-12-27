import { Op } from 'sequelize';
import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  HasMany,
  Model,
  Table,
} from 'sequelize-typescript';
import { UserModel } from './user.model';
import { VendorModel } from './vendor.model';
import { VendorDomainEventModel } from './vendor-domain-event.model';

export type DomainStatus = 'pending' | 'verified' | 'active' | 'failed';
export type SslStatus = 'pending' | 'active' | 'failed';

/** A DNS record the vendor adds at their DNS provider. */
export interface DnsRecord {
  type: 'TXT' | 'CNAME' | 'A';
  /** Full name, e.g. _ojalanta.shop.example.com */
  name: string;
  value: string;
  purpose: 'ownership' | 'routing' | 'host_verification';
}

/**
 * A hostname a business connects to its shop (migration 20261231000011).
 * Only an `active` domain serves the shop; the hostname is unique among
 * verified rows, so an unverified claim never blocks the real owner.
 */
@Table({
  tableName: 'vendor_domains',
  underscored: true,
  timestamps: true,
  paranoid: true,
  indexes: [
    {
      name: 'vendor_domains_vendor_host_uq',
      unique: true,
      fields: ['vendor_id', 'hostname'],
      where: { deleted_at: null },
    },
    {
      name: 'vendor_domains_verified_host_uq',
      unique: true,
      fields: ['hostname'],
      where: { verified_at: { [Op.ne]: null }, deleted_at: null },
    },
    {
      name: 'vendor_domains_primary_uq',
      unique: true,
      fields: ['vendor_id'],
      where: { is_primary: true, deleted_at: null },
    },
    { name: 'vendor_domains_hostname_idx', fields: ['hostname'] },
    { name: 'vendor_domains_status_idx', fields: ['status'] },
  ],
})
export class VendorDomainModel extends Model<VendorDomainModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @BelongsTo(() => VendorModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  vendor: VendorModel;

  @Column({ type: DataType.STRING(253), allowNull: false })
  hostname: string;

  @Column({
    type: DataType.ENUM('pending', 'verified', 'active', 'failed'),
    allowNull: false,
    defaultValue: 'pending',
  })
  status: DomainStatus;

  @Column({
    type: DataType.ENUM('pending', 'active', 'failed'),
    allowNull: false,
    defaultValue: 'pending',
  })
  ssl_status: SslStatus;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  is_primary: boolean;

  @Column({ type: DataType.STRING(64), allowNull: false })
  verification_token: string;

  /** Which DomainProvider attached it: 'vercel' or 'manual'. */
  @Column({ type: DataType.STRING(20), allowNull: false })
  provider: string;

  @Column({ type: DataType.STRING(200), allowNull: true })
  provider_ref: string | null;

  /** Extra DNS records the host asks for (e.g. Vercel's own TXT), shown to the vendor. */
  @Column({ type: DataType.JSONB, allowNull: true })
  provider_records: DnsRecord[] | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  failure_reason: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  verified_at: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  activated_at: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  last_checked_at: Date | null;

  /** Checked automatically until then; after it, failed (the vendor can check again). */
  @Column({ type: DataType.DATE, allowNull: true })
  check_until: Date | null;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  created_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'created_by',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  creator: UserModel;

  @HasMany(() => VendorDomainEventModel, 'domain_id')
  events: VendorDomainEventModel[];
}
