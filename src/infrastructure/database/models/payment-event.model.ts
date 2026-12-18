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
@Table({ tableName: 'payment_events', underscored: true, timestamps: true })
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

  @CreatedAt
  @Column({ field: 'created_at' })
  created_at: Date;

  @UpdatedAt
  @Column({ field: 'updated_at' })
  updated_at: Date;
}
