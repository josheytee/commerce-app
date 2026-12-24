import { Op } from 'sequelize';
import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';
import { VendorModel } from './vendor.model';

export enum PayoutStatus {
  /** Asked for by the vendor; the money is reserved in the ledger. */
  REQUESTED = 'requested',
  /** Approved; a Flutterwave transfer is in flight. */
  PROCESSING = 'processing',
  PAID = 'paid',
  /** The transfer failed; the money went back to the vendor's balance. */
  FAILED = 'failed',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
}

/** Who asked for a payout. */
export type PayoutSource = 'vendor' | 'scheduled' | 'retry' | 'instant';

export const OPEN_PAYOUT_STATUSES = [PayoutStatus.REQUESTED, PayoutStatus.PROCESSING];

/**
 * A vendor's request to be paid. The bank account is copied in when it is
 * requested, so later account changes do not redirect it.
 */
@Table({
  tableName: 'vendor_payouts',
  underscored: true,
  timestamps: true,
  indexes: [
    { fields: ['vendor_id', 'created_at'], name: 'vendor_payouts_vendor_idx' },
    { fields: ['status'], name: 'vendor_payouts_status_idx' },
    {
      unique: true,
      fields: ['vendor_id'],
      where: { status: OPEN_PAYOUT_STATUSES },
      name: 'vendor_payouts_one_open_uq',
    },
    { unique: true, fields: ['retry_of'], where: { retry_of: { [Op.ne]: null } }, name: 'vendor_payouts_retry_of_uq' },
  ],
})
export class VendorPayoutModel extends Model<VendorPayoutModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @BelongsTo(() => VendorModel)
  vendor: VendorModel;

  @Column({ type: DataType.DECIMAL(14, 2), allowNull: false })
  amount: string;

  @Column({ type: DataType.STRING(3), allowNull: false, defaultValue: 'NGN' })
  currency: string;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: PayoutStatus.REQUESTED })
  status: PayoutStatus;

  /** Our transfer reference, sent to Flutterwave. */
  @Column({ type: DataType.STRING(64), allowNull: false, unique: true })
  reference: string;

  @Column({ type: DataType.STRING(20), allowNull: false })
  bank_code: string;

  @Column({ type: DataType.STRING(150), allowNull: false })
  bank_name: string;

  @Column({ type: DataType.STRING(20), allowNull: false })
  account_number: string;

  @Column({ type: DataType.STRING(200), allowNull: false })
  account_name: string;

  /** Null for a payout the scheduled run requested. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  requested_by: number | null;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: 'vendor' })
  source: PayoutSource;

  /** The failed payout this one retries. */
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
    references: { model: 'vendor_payouts', key: 'id' },
    onDelete: 'RESTRICT',
  })
  retry_of: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  reviewed_by: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  reviewed_at: Date | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  rejection_reason: string | null;

  @Column({ type: DataType.STRING(40), allowNull: true })
  transfer_id: string | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  failure_reason: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  paid_at: Date | null;

  /** Instant payout fee kept by Ojalanta; the transfer sends amount - fee_amount. 0 otherwise. */
  @Column({ type: DataType.DECIMAL(14, 2), allowNull: false, defaultValue: 0 })
  fee_amount: string;

  /** What the payment provider last reported: amount sent, its fee, and status. */
  @Column({ type: DataType.DECIMAL(14, 2), allowNull: true })
  provider_amount: string | null;

  @Column({ type: DataType.DECIMAL(14, 2), allowNull: true })
  provider_fee: string | null;

  @Column({ type: DataType.STRING(20), allowNull: true })
  provider_status: string | null;
}
