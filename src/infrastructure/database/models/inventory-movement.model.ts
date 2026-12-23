import {
  Column,
  CreatedAt,
  DataType,
  Model,
  Table,
} from 'sequelize-typescript';
import { InventoryActorTypeEnum, InventoryMovementTypeEnum } from 'src/shared';

/**
 * One change to a variant's stock on hand or reserved quantity. Append-only:
 * a database trigger refuses UPDATE and DELETE. Written in the same
 * transaction as the change it records (see InventoryLedgerService).
 * No foreign keys: history outlives the variants, orders and users it names.
 */
@Table({
  tableName: 'inventory_movements',
  underscored: true,
  timestamps: true,
  updatedAt: false,
  indexes: [
    {
      name: 'inv_mov_vendor_created_idx',
      fields: ['vendor_id', 'created_at', 'id'],
    },
    {
      name: 'inv_mov_variant_created_idx',
      fields: ['variant_id', 'created_at'],
    },
    { name: 'inv_mov_vendor_type_idx', fields: ['vendor_id', 'movement_type'] },
    { name: 'inv_mov_order_idx', fields: ['order_id'] },
  ],
})
export class InventoryMovementModel extends Model<InventoryMovementModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  inventory_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: false })
  variant_id: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  product_id: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @Column({ type: DataType.INTEGER, allowNull: true })
  store_id: number | null;

  @Column({
    type: DataType.ENUM(...Object.values(InventoryMovementTypeEnum)),
    allowNull: false,
  })
  movement_type: InventoryMovementTypeEnum;

  @Column({ type: DataType.INTEGER, allowNull: false })
  stock_before: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  stock_change: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  stock_after: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  reserved_before: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  reserved_change: number;

  @Column({ type: DataType.INTEGER, allowNull: false })
  reserved_after: number;

  @Column({ type: DataType.STRING(50), allowNull: true })
  reason: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  note: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  order_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  order_item_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  reservation_id: number | null;

  @Column({ type: DataType.STRING(20), allowNull: false })
  actor_type: InventoryActorTypeEnum;

  @Column({ type: DataType.INTEGER, allowNull: true })
  actor_id: number | null;

  @CreatedAt
  @Column({ type: DataType.DATE, field: 'created_at', allowNull: false })
  created_at: Date;
}
