import {
  Column,
  CreatedAt,
  DataType,
  Model,
  Table,
} from 'sequelize-typescript';

/**
 * An earlier slug of a vendor, store or product, so links shared before a
 * rename keep working. See src/modules/public-links/public-slug.ts.
 */
@Table({
  tableName: 'slug_redirects',
  underscored: true,
  timestamps: true,
  updatedAt: false,
  indexes: [
    {
      name: 'slug_redirects_type_slug_uq',
      unique: true,
      fields: ['resource_type', 'old_slug'],
    },
    {
      name: 'slug_redirects_resource_idx',
      fields: ['resource_type', 'resource_id'],
    },
  ],
})
export class SlugRedirectModel extends Model<SlugRedirectModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: number;

  /** vendor | store | product */
  @Column({ type: DataType.STRING(16), allowNull: false })
  resource_type: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  old_slug: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  resource_id: number;

  @CreatedAt
  @Column
  created_at: Date;
}
