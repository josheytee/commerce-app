import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  Table,
} from 'sequelize-typescript';
import { ProductModel } from './product.model';
import { SectionModel } from './section.model';

/**
 * A product in a section, at a position (migration 20261231000009). A
 * product can be in several of its store's sections; the database refuses a
 * section and product from different stores, and keeps each product's main
 * section (products.section_id) among them.
 */
@Table({
  tableName: 'section_products',
  underscored: true,
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['section_id', 'product_id'],
      name: 'section_products_unique',
    },
    { fields: ['product_id'], name: 'section_products_product_idx' },
    {
      fields: ['section_id', 'sort_order', 'product_id'],
      name: 'section_products_order_idx',
    },
  ],
})
export class SectionProductModel extends Model<SectionProductModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => SectionModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  section_id: number;

  @BelongsTo(() => SectionModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  section: SectionModel;

  @ForeignKey(() => ProductModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  product_id: number;

  @BelongsTo(() => ProductModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  product: ProductModel;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  sort_order: number;
}
