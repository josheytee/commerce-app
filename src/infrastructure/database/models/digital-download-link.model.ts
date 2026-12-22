import {
  BelongsTo,
  Column,
  CreatedAt,
  DataType,
  ForeignKey,
  Model,
  Table,
} from 'sequelize-typescript';
import { DigitalDeliveryModel } from './digital-deliveries.model';
import { DigitalFileModel } from './digital-file.model';

/**
 * A short-lived download link, made when a buyer clicks Download. Only the
 * SHA-256 of its token is kept, so a database read can't be turned into
 * working links.
 */
@Table({
  tableName: 'digital_download_links',
  underscored: true,
  timestamps: true,
  updatedAt: false,
  indexes: [
    { name: 'digital_download_links_expires_idx', fields: ['expires_at'] },
  ],
})
export class DigitalDownloadLinkModel extends Model<DigitalDownloadLinkModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: number;

  @Column({ type: DataType.STRING(64), allowNull: false, unique: true })
  token_hash: string;

  @ForeignKey(() => DigitalDeliveryModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  delivery_id: number;

  @BelongsTo(() => DigitalDeliveryModel, { onDelete: 'CASCADE' })
  delivery: DigitalDeliveryModel;

  @ForeignKey(() => DigitalFileModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  file_id: number;

  @BelongsTo(() => DigitalFileModel, { onDelete: 'CASCADE' })
  file: DigitalFileModel;

  @Column({ type: DataType.INTEGER, allowNull: false })
  customer_id: number;

  @Column({ type: DataType.DATE, allowNull: false })
  expires_at: Date;

  @CreatedAt
  @Column({ field: 'created_at' })
  declare created_at: Date;
}
