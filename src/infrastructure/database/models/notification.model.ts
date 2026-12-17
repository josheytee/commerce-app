import { Column, DataType, Model, Table } from 'sequelize-typescript';

export enum NotificationStatus {
  PENDING = 'pending',
  SENDING = 'sending',
  SENT = 'sent',
  FAILED = 'failed',
}

/**
 * Outbox of messages to send. Rows are written in the same transaction as
 * the change they report (so a rolled-back change sends nothing) and sent
 * by NotificationService's sweep, with retries. `dedupe_key` makes
 * enqueueing the same event twice a no-op.
 */
@Table({
  tableName: 'notifications',
  underscored: true,
  timestamps: true,
  indexes: [
    { fields: ['status', 'next_attempt_at'], name: 'notifications_due_idx' },
    { unique: true, fields: ['dedupe_key'], name: 'notifications_dedupe_uq' },
  ],
})
export class NotificationModel extends Model<NotificationModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: 'email' })
  channel: string;

  @Column({ type: DataType.STRING(320), allowNull: false })
  recipient: string;

  @Column({ type: DataType.STRING(60), allowNull: false })
  template: string;

  @Column({ type: DataType.JSONB, allowNull: false, defaultValue: {} })
  data: Record<string, any>;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: NotificationStatus.PENDING })
  status: NotificationStatus;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  attempts: number;

  @Column({ type: DataType.DATE, allowNull: false })
  next_attempt_at: Date;

  @Column({ type: DataType.STRING(500), allowNull: true })
  last_error: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  sent_at: Date | null;

  @Column({ type: DataType.STRING(150), allowNull: true })
  dedupe_key: string | null;
}
