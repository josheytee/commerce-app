import {
  Column,
  CreatedAt,
  DataType,
  Model,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';

/**
 * One row per payment notification or verification we processed, unique per
 * (provider, provider_event_id). Used to process each provider event once and
 * to reconcile payments that could not be applied automatically.
 */
@Table({
  tableName: 'payment_events',
  underscored: true,
  timestamps: true,
  // As in the database (migration 20261217000001)
  indexes: [
    { name: 'payment_events_provider_event_unique', unique: true, fields: ['provider', 'provider_event_id'] },
    { name: 'payment_events_tx_ref_idx', fields: ['tx_ref'] },
    { name: 'payment_events_session_idx', fields: ['checkout_session_id'] },
  ],
})
export class PaymentEventModel extends Model<PaymentEventModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @Column({ type: DataType.STRING(30), allowNull: false })
  provider: string;

  /** 'webhook' | 'redirect' | 'admin' */
  @Column({ type: DataType.STRING(20), allowNull: false })
  source: string;

  @Column({ type: DataType.STRING(120), allowNull: false })
  provider_event_id: string;

  @Column({ type: DataType.STRING(120) })
  tx_ref: string | null;

  @Column({ type: DataType.STRING(120) })
  transaction_id: string | null;

  @Column({ type: DataType.INTEGER })
  checkout_session_id: number | null;

  @Column({ type: DataType.STRING(30), allowNull: false })
  status: string;

  @Column({ type: DataType.DECIMAL(12, 2) })
  amount: string | null;

  @Column({ type: DataType.STRING(3) })
  currency: string | null;

  /** What we did with it; see PaymentOutcome. */
  @Column({ type: DataType.STRING(40) })
  outcome: string | null;

  @Column({ type: DataType.TEXT })
  error: string | null;

  @Column({ type: DataType.JSONB })
  payload: Record<string, unknown> | null;

  @Column({ type: DataType.DATE })
  processed_at: Date | null;

  /** Staff dealt with a payment problem (e.g. refunded it) and closed it. */
  @Column({ type: DataType.DATE })
  resolved_at: Date | null;

  @Column({ type: DataType.INTEGER })
  resolved_by: number | null;

  @Column({ type: DataType.STRING(500) })
  resolution_note: string | null;

  @CreatedAt
  @Column({ field: 'created_at' })
  created_at: Date;

  @UpdatedAt
  @Column({ field: 'updated_at' })
  updated_at: Date;
}
