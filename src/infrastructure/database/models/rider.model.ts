import { BelongsTo, Column, DataType, Default, ForeignKey, Model, Table } from 'sequelize-typescript';
import { RiderStatusEnum } from 'src/shared';
import { UserModel } from './user.model';
import { VendorModel } from './vendor.model';

/**
 * A rider is a user account with a rider profile. `vendor_id` null means
 * the platform's own fleet (managed by admins); otherwise the rider
 * belongs to that vendor and only delivers its orders.
 */
@Table({
  tableName: 'riders',
  timestamps: true,
  underscored: true,
  indexes: [
    { unique: true, fields: ['user_id'], name: 'riders_user_uq' },
    { fields: ['vendor_id'], name: 'riders_vendor_idx' },
  ],
})
export class RiderModel extends Model<RiderModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  user_id: number;

  @BelongsTo(() => UserModel)
  user: UserModel;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  vendor_id: number | null;

  @Column({ type: DataType.STRING(120), allowNull: false })
  name: string;

  @Column({ type: DataType.STRING(30), allowNull: true })
  phone: string | null;

  /** The rider's own availability toggle (busy is set while delivering). */
  @Default(RiderStatusEnum.OFFLINE)
  @Column({ type: DataType.STRING(20), allowNull: false })
  status: RiderStatusEnum;

  /** Switched off by the vendor or admin; an inactive rider can do nothing. */
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  is_active: boolean;

  @Column(DataType.DECIMAL(10, 7))
  current_lat: number | null;

  @Column(DataType.DECIMAL(10, 7))
  current_lng: number | null;

  @Column(DataType.DATE)
  location_updated_at: Date | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  created_by: number | null;
}
