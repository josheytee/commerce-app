import { Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';
import { VendorModel } from './vendor.model';

/**
 * The bank account a vendor's payouts go to: one per vendor. The holder's
 * name comes from the bank (via Flutterwave), never from the vendor.
 * `changed_at` starts the cooldown before payouts may go to a new account.
 */
@Table({ tableName: 'vendor_payout_accounts', underscored: true, timestamps: true })
export class VendorPayoutAccountModel extends Model<VendorPayoutAccountModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false, unique: true })
  vendor_id: number;

  @Column({ type: DataType.STRING(20), allowNull: false })
  bank_code: string;

  @Column({ type: DataType.STRING(150), allowNull: false })
  bank_name: string;

  @Column({ type: DataType.STRING(20), allowNull: false })
  account_number: string;

  @Column({ type: DataType.STRING(200), allowNull: false })
  account_name: string;

  @Column({ type: DataType.STRING(3), allowNull: false, defaultValue: 'NGN' })
  currency: string;

  @Column({ type: DataType.DATE, allowNull: false })
  changed_at: Date;

  @Column({ type: DataType.INTEGER, allowNull: true })
  changed_by: number | null;
}
