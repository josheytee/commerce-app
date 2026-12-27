import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  Table,
} from 'sequelize-typescript';
import { UserModel } from './user.model';
import { VendorModel } from './vendor.model';
import { VendorDomainModel } from './vendor-domain.model';

/** What happened to a custom domain (migration 20261231000011). */
@Table({
  tableName: 'vendor_domain_events',
  underscored: true,
  timestamps: true,
  indexes: [{ name: 'vendor_domain_events_domain_idx', fields: ['domain_id'] }],
})
export class VendorDomainEventModel extends Model<VendorDomainEventModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorDomainModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  domain_id: number;

  @BelongsTo(() => VendorDomainModel, {
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  domain: VendorDomainModel;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @BelongsTo(() => VendorModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  vendor: VendorModel;

  /** added, check, verified, active, failed, primary, removed, provider_error */
  @Column({ type: DataType.STRING(30), allowNull: false })
  type: string;

  @Column({ type: DataType.STRING(500), allowNull: true })
  message: string | null;

  @Column({ type: DataType.JSONB, allowNull: true })
  data: Record<string, unknown> | null;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  created_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'created_by',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  actor: UserModel;
}
