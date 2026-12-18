import {
  Table,
  Column,
  Model,
  HasMany,
  BelongsTo,
  ForeignKey,
  PrimaryKey,
  AutoIncrement,
  DataType,
  AllowNull,
  Default,
} from 'sequelize-typescript';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';

/**
 * A vendor's line of business ("Fashion & Apparel"). Two levels: main
 * categories (level 0) and their subcategories (level 1, parent_id set).
 * Managed by platform staff (admin/categories); vendors pick one at
 * onboarding.
 */
@Table({
  timestamps: true,
  underscored: true,
  tableName: 'categories',
})
export class CategoryModel extends Model<CategoryModel> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @AllowNull(false)
  @Column({ type: DataType.STRING(100), unique: true })
  name: string;

  /** For URLs (/category/fashion-apparel). */
  @Column({ type: DataType.STRING(100), unique: true })
  slug: string;

  @Column(DataType.TEXT)
  description: string;

  @Column(DataType.STRING(255))
  icon: string;

  @Column(DataType.STRING(255))
  image: string;

  @ForeignKey(() => CategoryModel)
  @Column({ type: DataType.INTEGER, onDelete: 'SET NULL', onUpdate: 'CASCADE' })
  parent_id: number | null;

  @BelongsTo(() => CategoryModel, 'parent_id')
  parent: CategoryModel;

  @HasMany(() => CategoryModel, 'parent_id')
  children: CategoryModel[];

  /** 0 for a main category, 1 for a subcategory. */
  @AllowNull(false)
  @Default(0)
  @Column(DataType.INTEGER)
  level: number;

  @AllowNull(false)
  @Default(0)
  @Column(DataType.INTEGER)
  sort_order: number;

  @AllowNull(false)
  @Default(true)
  @Column(DataType.BOOLEAN)
  is_active: boolean;

  @Column(DataType.STRING(255))
  meta_title: string;

  @Column(DataType.TEXT)
  meta_description: string;

  @Column(DataType.STRING(255))
  meta_keywords: string;

  @HasMany(() => VendorModel)
  vendors: VendorModel[];
}
