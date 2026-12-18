import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';
import { CustomerModel } from './customer.model';
import { ProductModel } from './product.model';

/** A product a customer saved for later (the storefront's heart). */
@Table({
  tableName: 'wishlist_items',
  underscored: true,
  timestamps: true,
  indexes: [{ unique: true, fields: ['customer_id', 'product_id'], name: 'wishlist_items_customer_product_uq' }],
})
export class WishlistItemModel extends Model<WishlistItemModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => CustomerModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  customer_id: number;

  @ForeignKey(() => ProductModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  product_id: number;

  @BelongsTo(() => ProductModel, { onDelete: 'CASCADE' })
  product: ProductModel;
}
