import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  Table,
} from 'sequelize-typescript';
import { UserModel } from './user.model';
import { VendorModel } from './vendor.model';

/**
 * A business's storefront design (migration 20261231000010): the draft the
 * vendor edits and the published design customers see. Both hold checked
 * settings (storefront-design/design-schema.ts), never CSS or HTML.
 */
@Table({
  tableName: 'storefront_designs',
  underscored: true,
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['vendor_id'],
      name: 'storefront_designs_vendor_unique',
    },
  ],
})
export class StorefrontDesignModel extends Model<StorefrontDesignModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @BelongsTo(() => VendorModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  vendor: VendorModel;

  @Column({ type: DataType.JSONB, allowNull: false })
  draft: Record<string, unknown>;

  @Column({ type: DataType.DATE, allowNull: false })
  draft_updated_at: Date;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  draft_updated_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'draft_updated_by',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  draftEditor: UserModel;

  @Column({ type: DataType.JSONB, allowNull: true })
  published: Record<string, unknown> | null;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  published_version: number;

  @Column({ type: DataType.DATE, allowNull: true })
  published_at: Date | null;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  published_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'published_by',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  publisher: UserModel;
}
