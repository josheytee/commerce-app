// src/models/audit-log.model.ts
import {
  Table,
  Column,
  Model,
  DataType,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  ForeignKey,
} from 'sequelize-typescript';
import { UserModel } from './user.model';

@Table({
  timestamps: false,
  underscored: true,
  tableName: 'audit_logs',
})
export class AuditLogModel extends Model<AuditLogModel> {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.INTEGER)
  id!: number;

  @AllowNull(false)
  @ForeignKey(() => UserModel)
  @Column(DataType.INTEGER)
  user_id!: number;

  @AllowNull(false)
  @Column(DataType.STRING(255))
  action!: string;

  /** The kind of record acted on, e.g. 'vendor'. */
  @Column(DataType.STRING(100))
  entity?: string;

  @Column(DataType.INTEGER)
  entity_id?: number;

  @Column(DataType.STRING(45))
  ip_address?: string;

  @Column(DataType.TEXT)
  user_agent?: string;

  @Column(DataType.JSONB)
  old_values?: Record<string, unknown> | null;

  @Column(DataType.JSONB)
  new_values?: Record<string, unknown> | null;

  @Column({ type: DataType.DATE, defaultValue: DataType.NOW })
  created_at?: Date;
}
