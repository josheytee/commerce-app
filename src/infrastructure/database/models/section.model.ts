import {
  Table,
  Column,
  Model,
  ForeignKey,
  BelongsTo,
  HasMany,
  PrimaryKey,
  AutoIncrement,
  DataType,
} from 'sequelize-typescript';
import { StoreModel } from './store.model';
import { ProductModel } from './product.model';

@Table({
  timestamps: true,
  underscored: true,
  paranoid: true,
  tableName: 'sections',
  // A slug is unique within its store (migration 20261229000003).
  indexes: [{ name: 'sections_store_slug_unique', unique: true, fields: ['store_id', 'slug'] }],
})
export class SectionModel extends Model<SectionModel> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @Column
  name: string;

  @Column
  slug: string;

  @Column
  cover: string;

  @Column
  description: string;

  @Column
  sort_order: number;

  @Column
  is_active: boolean;

  /** Label on product cards (at most two per card, in section order). */
  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  show_on_cards: boolean;

  /** A block on the vendor page and its own page (/vendor/:slug/sections/:section). */
  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  show_on_storefront: boolean;

  @Column
  meta_title: string;

  @Column
  meta_description: string;

  // @Column
  // status: string;

  @ForeignKey(() => SectionModel)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  parent_id: number;

  @BelongsTo(() => SectionModel, { onDelete: 'CASCADE' })
  parent: SectionModel;

  @ForeignKey(() => StoreModel)
  @Column
  store_id: number;

  @BelongsTo(() => StoreModel)
  store: StoreModel;

  @HasMany(() => SectionModel)
  children: SectionModel[];

  @HasMany(() => ProductModel)
  products: ProductModel[];
}
