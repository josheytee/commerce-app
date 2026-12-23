import { Column, CreatedAt, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';
import { VendorModel } from './vendor.model';

export enum LedgerEntryType {
  /** Vendor's share of a delivered order (after commission). */
  SALE = 'sale',
  /** Vendor's share of a refund given after the sale was credited. */
  REFUND = 'refund',
  /** Money reserved for a payout request. */
  PAYOUT = 'payout',
  /** A payout that was rejected, cancelled or failed: the money comes back. */
  PAYOUT_REVERSAL = 'payout_reversal',
  /** Manual correction by a platform admin (with a reason). */
  ADJUSTMENT = 'adjustment',
}

/**
 * Append-only record of money the platform owes each vendor. Amounts are
 * signed (credits positive). A vendor's balance is the sum of its entries;
 * the available balance only counts entries past their available_at (the
 * hold period after delivery). Entries are never updated or deleted.
 */
@Table({
  tableName: 'vendor_ledger_entries',
  underscored: true,
  timestamps: true,
  updatedAt: false,
  indexes: [
    { fields: ['vendor_id', 'available_at'], name: 'vle_vendor_available_idx' },
    { fields: ['vendor_id', 'created_at'], name: 'vle_vendor_created_idx' },
    { unique: true, fields: ['order_id'], where: { type: 'sale' }, name: 'vle_one_sale_per_order_uq' },
    { unique: true, fields: ['refund_id'], where: { type: 'refund' }, name: 'vle_one_entry_per_refund_uq' },
    { unique: true, fields: ['payout_id', 'type'], name: 'vle_payout_type_uq' },
  ],
})
export class VendorLedgerEntryModel extends Model<VendorLedgerEntryModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @Column({ type: DataType.STRING(30), allowNull: false })
  type: LedgerEntryType;

  /** Signed: credits positive, debits negative. */
  @Column({ type: DataType.DECIMAL(14, 2), allowNull: false })
  amount: string;

  @Column({ type: DataType.STRING(3), allowNull: false, defaultValue: 'NGN' })
  currency: string;

  @Column({ type: DataType.INTEGER, allowNull: true })
  order_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  refund_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  payout_id: number | null;

  /** When the amount counts towards the available balance. */
  @Column({ type: DataType.DATE, allowNull: false })
  available_at: Date;

  @Column({ type: DataType.STRING(500), allowNull: true })
  description: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  created_by: number | null;

  @CreatedAt
  @Column({ field: 'created_at' })
  created_at: Date;
}
