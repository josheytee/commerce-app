import {
  BelongsTo,
  CreatedAt,
  Column,
  DataType,
  ForeignKey,
  Model,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';
import { ProductModel } from './product.model';
import { UserModel } from './user.model';

/** Why a shopper reported a product. */
export const PRODUCT_REPORT_REASONS = [
  'counterfeit',
  'prohibited',
  'misleading',
  'offensive',
  'scam',
  'other',
] as const;
export type ProductReportReason = (typeof PRODUCT_REPORT_REASONS)[number];

/** open → actioned (staff took the product down) or dismissed. */
export type ProductReportStatus = 'open' | 'actioned' | 'dismissed';

/** A shopper reporting a product to the platform. */
@Table({ tableName: 'product_reports', underscored: true, timestamps: true })
export class ProductReportModel extends Model<ProductReportModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => ProductModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  product_id: number;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  user_id: number | null;

  @Column({ type: DataType.STRING(32), allowNull: false })
  reason: ProductReportReason;

  @Column({ type: DataType.TEXT, allowNull: true })
  details: string | null;

  @Column({ type: DataType.STRING(16), allowNull: false, defaultValue: 'open' })
  status: ProductReportStatus;

  @Column({ type: DataType.INTEGER, allowNull: true })
  resolved_by: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  resolved_at: Date | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  resolution_note: string | null;

  @BelongsTo(() => ProductModel, { onDelete: 'CASCADE' })
  product: ProductModel;

  @BelongsTo(() => UserModel, { foreignKey: 'user_id', constraints: false })
  user: UserModel;

  @CreatedAt
  @Column
  created_at: Date;

  @UpdatedAt
  @Column
  updated_at: Date;
}
