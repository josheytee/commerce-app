import {
  Table,
  Column,
  Model,
  PrimaryKey,
  AutoIncrement,
  DataType,
  CreatedAt,
  UpdatedAt,
  Default,
  BelongsTo,
  ForeignKey,
  AllowNull,
} from 'sequelize-typescript';
import { ReviewTypeEnum } from 'src/shared';
import { UserModel } from './user.model';
import { CustomerModel } from './customer.model';
import { OrderModel } from './order.model';
import { OrderItemModel } from './order-item.model';
import { ProductModel } from './product.model';
import { ProductVariantModel } from './product-variant.model';
import { VendorModel } from './vendor.model';
import { StoreModel } from './store.model';

export const REVIEW_STATUSES = ['published', 'hidden', 'removed'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/**
 * A customer's review of a product they bought: one per delivered order
 * item (reviews_order_item_unique). Only `published` reviews are public and
 * counted in the product's and vendor's ratings; staff can hide (and
 * restore) or remove one. Rows without an order item predate verified
 * reviews and are never shown or counted.
 */
@Table({
  tableName: 'reviews',
  timestamps: true,
  underscored: true,
  indexes: [
    { name: 'reviews_entity_index', fields: ['entity_type', 'entity_id'] },
    { name: 'reviews_user_index', fields: ['user_id'] },
    { name: 'reviews_approved_index', fields: ['is_approved'] },
    {
      name: 'reviews_order_item_unique',
      unique: true,
      fields: ['order_item_id'],
    },
    {
      name: 'reviews_product_status_created_idx',
      fields: ['product_id', 'status', 'created_at'],
    },
    {
      name: 'reviews_vendor_status_created_idx',
      fields: ['vendor_id', 'status', 'created_at'],
    },
    { name: 'reviews_customer_idx', fields: ['customer_id'] },
    { name: 'reviews_status_created_idx', fields: ['status', 'created_at'] },
  ],
})
export class ReviewModel extends Model<ReviewModel> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @Column({ type: DataType.STRING(255), allowNull: true })
  title: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  content: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(ReviewTypeEnum)),
    allowNull: false,
  })
  entity_type: ReviewTypeEnum;

  @Column({ type: DataType.INTEGER, allowNull: false })
  entity_id: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  user_id: number;

  @BelongsTo(() => UserModel, 'user_id')
  user: UserModel;

  // ============ WHAT WAS BOUGHT ============

  @ForeignKey(() => CustomerModel)
  @AllowNull(true)
  @Column({ onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  customer_id: number | null;

  @BelongsTo(() => CustomerModel)
  customer: CustomerModel;

  @ForeignKey(() => OrderModel)
  @AllowNull(true)
  @Column({ onDelete: 'RESTRICT', onUpdate: 'CASCADE' })
  order_id: number | null;

  @BelongsTo(() => OrderModel)
  order: OrderModel;

  @ForeignKey(() => OrderItemModel)
  @AllowNull(true)
  @Column({ onDelete: 'RESTRICT', onUpdate: 'CASCADE' })
  order_item_id: number | null;

  @BelongsTo(() => OrderItemModel)
  order_item: OrderItemModel;

  @ForeignKey(() => ProductModel)
  @AllowNull(true)
  @Column({ onDelete: 'RESTRICT', onUpdate: 'CASCADE' })
  product_id: number | null;

  @BelongsTo(() => ProductModel, {
    foreignKey: 'product_id',
    constraints: true,
  })
  product: ProductModel;

  @ForeignKey(() => ProductVariantModel)
  @AllowNull(true)
  @Column({ onDelete: 'SET NULL', onUpdate: 'CASCADE' })
  variant_id: number | null;

  @BelongsTo(() => ProductVariantModel)
  variant: ProductVariantModel;

  @ForeignKey(() => VendorModel)
  @AllowNull(true)
  @Column({ onDelete: 'RESTRICT', onUpdate: 'CASCADE' })
  vendor_id: number | null;

  @BelongsTo(() => VendorModel)
  vendor: VendorModel;

  @ForeignKey(() => StoreModel)
  @AllowNull(true)
  @Column({ onDelete: 'SET NULL', onUpdate: 'CASCADE' })
  store_id: number | null;

  @BelongsTo(() => StoreModel)
  store: StoreModel;

  // ============ RATING ============

  @Default(0)
  @Column({ type: DataType.INTEGER })
  rating: number;

  @Column({ type: DataType.INTEGER, defaultValue: 0 })
  helpful_count: number;

  @Column({ type: DataType.INTEGER, defaultValue: 0 })
  not_helpful_count: number;

  /** Written by a customer who bought the item (every order item review). */
  @Column({ type: DataType.BOOLEAN, defaultValue: false })
  is_verified: boolean;

  @Default(false)
  @Column({ type: DataType.BOOLEAN })
  is_approved: boolean;

  @Column({ type: DataType.DATE, allowNull: true })
  approved_at: Date;

  @Column({ type: DataType.INTEGER, allowNull: true })
  approved_by: number;

  // ============ MODERATION ============

  @AllowNull(false)
  @Default('published')
  @Column({ type: DataType.STRING(20) })
  status: ReviewStatus;

  @Column({ type: DataType.DATE, allowNull: true })
  moderated_at: Date | null;

  @ForeignKey(() => UserModel)
  @AllowNull(true)
  @Column({ onDelete: 'SET NULL', onUpdate: 'CASCADE' })
  moderated_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'moderated_by',
    as: 'moderator',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  moderator: UserModel | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  moderation_reason: string | null;

  @Column({ type: DataType.JSONB, allowNull: true })
  metadata: Record<string, any>;

  @CreatedAt
  @Column
  created_at: Date;

  @UpdatedAt
  @Column
  updated_at: Date;
}
