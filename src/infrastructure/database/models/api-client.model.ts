import {
  BelongsTo,
  Column,
  CreatedAt,
  DataType,
  ForeignKey,
  Model,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';
import { VendorModel } from './vendor.model';
import { UserModel } from './user.model';

/**
 * An application that calls the API: the platform's own storefront, Shop
 * Admin or mobile app (vendor_id null), or a vendor's custom storefront
 * (vendor_id set: it only sees and sells that vendor's catalogue).
 *
 * - publishable_key (pk_...): public, used from browsers and apps; limited
 *   to allowed_origins when the request comes from a browser.
 * - secret key (sk_...): server-to-server only; stored as a SHA-256 hash and
 *   shown once, when created or rotated.
 */
@Table({
  tableName: 'api_clients',
  underscored: true,
  timestamps: true,
  indexes: [
    { unique: true, fields: ['publishable_key'], name: 'api_clients_publishable_key_uq' },
    { unique: true, fields: ['secret_key_hash'], name: 'api_clients_secret_key_hash_uq' },
    { fields: ['vendor_id'], name: 'api_clients_vendor_idx' },
  ],
})
export class ApiClientModel extends Model<ApiClientModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @Column({ type: DataType.STRING(100), allowNull: false })
  name: string;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: true, onDelete: 'RESTRICT' })
  vendor_id: number | null;

  @BelongsTo(() => VendorModel, { foreignKey: 'vendor_id', as: 'vendor', onDelete: 'RESTRICT' })
  vendor?: VendorModel;

  @Column({ type: DataType.STRING(64), allowNull: false })
  publishable_key: string;

  @Column({ type: DataType.STRING(64), allowNull: false })
  secret_key_hash: string;

  /** Last 4 characters of the secret, to tell keys apart. */
  @Column({ type: DataType.STRING(8), allowNull: false })
  secret_key_hint: string;

  /** Browser origins allowed to use the publishable key, e.g. https://shop.example.com. Empty: any. */
  @Column({ type: DataType.JSONB, allowNull: false, defaultValue: [] })
  allowed_origins: string[];

  /** Requests per minute; null: the default (API_CLIENT_RATE_LIMIT_PER_MINUTE). */
  @Column({ type: DataType.INTEGER, allowNull: true })
  rate_limit_per_minute: number | null;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  created_by: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  last_used_at: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  revoked_at: Date | null;

  @CreatedAt
  @Column({ field: 'created_at' })
  created_at: Date;

  @UpdatedAt
  @Column({ field: 'updated_at' })
  updated_at: Date;
}
