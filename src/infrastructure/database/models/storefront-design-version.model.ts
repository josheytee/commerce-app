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

/** One publish of a business's storefront design (migration 20261231000010). Kept for restore. */
@Table({
  tableName: 'storefront_design_versions',
  underscored: true,
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['vendor_id', 'version'],
      name: 'storefront_design_versions_unique',
    },
  ],
})
export class StorefrontDesignVersionModel extends Model<StorefrontDesignVersionModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @BelongsTo(() => VendorModel, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  vendor: VendorModel;

  @Column({ type: DataType.INTEGER, allowNull: false })
  version: number;

  @Column({ type: DataType.JSONB, allowNull: false })
  settings: Record<string, unknown>;

  @Column({ type: DataType.INTEGER, allowNull: false })
  schema_version: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  restored_from: number | null;

  @ForeignKey(() => UserModel)
  @Column({ type: DataType.INTEGER, allowNull: true })
  published_by: number | null;

  @BelongsTo(() => UserModel, {
    foreignKey: 'published_by',
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
  publisher: UserModel;

  @Column({ type: DataType.DATE, allowNull: false })
  published_at: Date;
}
