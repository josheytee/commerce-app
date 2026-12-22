import { Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';
import { StoreModel } from './store.model';

/**
 * When a store takes bookings, in local (Lagos) time. A day may have
 * several ranges (e.g. 09:00-13:00 and 14:00-18:00); a day with none is closed.
 */
@Table({
  tableName: 'store_hours',
  underscored: true,
  timestamps: true,
  indexes: [{ fields: ['store_id', 'weekday'], name: 'store_hours_store_day_idx' }],
})
export class StoreHoursModel extends Model<StoreHoursModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => StoreModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  store_id: number;

  /** 0 = Sunday … 6 = Saturday. */
  @Column({ type: DataType.SMALLINT, allowNull: false })
  weekday: number;

  /** 'HH:MM:SS' */
  @Column({ type: DataType.TIME, allowNull: false })
  opens_at: string;

  @Column({ type: DataType.TIME, allowNull: false })
  closes_at: string;
}

/** A date the store takes no bookings (holiday, closure). */
@Table({
  tableName: 'store_closures',
  underscored: true,
  timestamps: true,
  indexes: [{ unique: true, fields: ['store_id', 'date'], name: 'store_closures_store_date_uq' }],
})
export class StoreClosureModel extends Model<StoreClosureModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => StoreModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  store_id: number;

  @Column({ type: DataType.DATEONLY, allowNull: false })
  date: string;

  @Column({ type: DataType.STRING(200), allowNull: true })
  reason: string | null;
}
