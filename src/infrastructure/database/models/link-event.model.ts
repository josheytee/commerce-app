import {
  Column,
  CreatedAt,
  DataType,
  Model,
  Table,
} from 'sequelize-typescript';

/**
 * A share click or a visit from a shared link. Counts only: no user, IP
 * address or user agent. See src/modules/public-links/link-events.ts.
 */
@Table({
  tableName: 'link_events',
  underscored: true,
  timestamps: true,
  updatedAt: false,
  indexes: [
    {
      name: 'link_events_resource_idx',
      fields: ['resource_type', 'resource_id', 'created_at'],
    },
    { name: 'link_events_vendor_idx', fields: ['vendor_id', 'created_at'] },
  ],
})
export class LinkEventModel extends Model<LinkEventModel> {
  @Column({ type: DataType.BIGINT, primaryKey: true, autoIncrement: true })
  declare id: number;

  /** share | visit */
  @Column({ type: DataType.STRING(16), allowNull: false })
  event: string;

  /** vendor | store | product | service */
  @Column({ type: DataType.STRING(16), allowNull: false })
  resource_type: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  resource_id: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  vendor_id: number | null;

  @Column({ type: DataType.STRING(32), allowNull: true })
  platform: string | null;

  @Column({ type: DataType.STRING(255), allowNull: true })
  referrer_host: string | null;

  @Column({ type: DataType.STRING(100), allowNull: true })
  utm_source: string | null;

  @Column({ type: DataType.STRING(100), allowNull: true })
  utm_medium: string | null;

  @Column({ type: DataType.STRING(100), allowNull: true })
  utm_campaign: string | null;

  @CreatedAt
  @Column
  created_at: Date;
}
