import {
  BelongsTo,
  Column,
  CreatedAt,
  DataType,
  ForeignKey,
  Model,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';
import { ProductModel } from './product.model';
import { ProductVariantModel } from './product-variant.model';
import { VendorModel } from './vendor.model';

/**
 * A file buyers of a digital variant download. The file itself is in
 * private storage under storage_key; only the API hands it out.
 */
@Table({
  tableName: 'digital_files',
  underscored: true,
  timestamps: true,
  indexes: [
    { name: 'digital_files_variant_idx', fields: ['variant_id'] },
    { name: 'digital_files_product_idx', fields: ['product_id'] },
  ],
})
export class DigitalFileModel extends Model<DigitalFileModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @ForeignKey(() => ProductModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  product_id: number;

  @ForeignKey(() => ProductVariantModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  variant_id: number;

  @BelongsTo(() => ProductVariantModel, { onDelete: 'CASCADE' })
  variant: ProductVariantModel;

  @Column({ type: DataType.STRING(255), allowNull: false })
  storage_key: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  file_name: string;

  @Column({ type: DataType.STRING(120), allowNull: false })
  mime_type: string;

  @Column({ type: DataType.BIGINT, allowNull: false })
  size_bytes: number;

  @CreatedAt
  @Column({ field: 'created_at' })
  declare created_at: Date;

  @UpdatedAt
  @Column({ field: 'updated_at' })
  declare updated_at: Date;
}
