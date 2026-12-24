import { Column, DataType, Model, Table } from 'sequelize-typescript';

/**
 * Platform-wide settings staff change at run time (fees, VAT, service
 * charge, settlement). One row per key, its value JSON validated by the
 * module that owns the key (e.g. src/modules/money/fee-settings.ts).
 * Every change is written to audit_logs.
 */
@Table({ tableName: 'platform_settings', underscored: true, timestamps: true })
export class PlatformSettingModel extends Model<PlatformSettingModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @Column({ type: DataType.STRING(64), allowNull: false, unique: true })
  key: string;

  @Column({ type: DataType.JSONB, allowNull: false })
  value: Record<string, unknown>;

  @Column({ type: DataType.INTEGER, allowNull: true })
  updated_by: number | null;

  declare created_at: Date;
  declare updated_at: Date;
}
