// ============================================================
// SHIPMENT (Child table — replaces fulfillment_details JSONB)

import {
    Table,
    PrimaryKey,
    AutoIncrement,
    Column,
    ForeignKey,
    AllowNull,
    DataType,
    CreatedAt,
    UpdatedAt,
    Model,
    BelongsTo,
    HasMany,
} from 'sequelize-typescript';
import { RiderModel } from './rider.model';
import { OrderModel } from './order.model';
import { ShipmentEventModel } from './shipment-events.model';

// ============================================================
@Table({
    timestamps: true,
    underscored: true,
    tableName: 'shipments',
    indexes: [
        { fields: ['order_id'], name: 'shipments_order_idx' },
        { fields: ['tracking_number'], name: 'shipments_tracking_idx' },
        { fields: ['status'], name: 'shipments_status_idx' },
    ],
})
export class ShipmentModel extends Model<ShipmentModel> {
    @PrimaryKey
    @AutoIncrement
    @Column
    id: number;

    @ForeignKey(() => OrderModel)
    @AllowNull(false)
    @Column
    order_id: number;

    @BelongsTo(() => OrderModel)
    order: OrderModel;

    @Column({ type: DataType.STRING(100) })
    carrier: string;

    @Column({ type: DataType.STRING(100) })
    tracking_number: string;

    @Column({ type: DataType.TEXT })
    tracking_url: string;

    @Column({
        type: DataType.ENUM(
            'pending',
            'label_created',
            'picked_up',
            'in_transit',
            'out_for_delivery',
            'delivered',
            'failed',
            'cancelled',
        ),
    })
    status: string;

    @Column({ type: DataType.DATE })
    estimated_delivery: Date;

    @Column({ type: DataType.DATE })
    actual_delivery: Date;

    /** The rider delivering this shipment, if a rider does. */
    @ForeignKey(() => RiderModel)
    @Column({ type: DataType.INTEGER, allowNull: true })
    rider_id: number | null;

    @BelongsTo(() => RiderModel)
    rider: RiderModel;

    @Column({ type: DataType.DATE })
    rider_assigned_at: Date | null;

    /** The vendor asked for a platform rider; admins assign one. */
    @Column({ type: DataType.DATE })
    rider_requested_at: Date | null;

    @Column({ type: DataType.DATE })
    picked_up_at: Date | null;

    /** The vendor has packed the order and it waits for the rider. */
    @Column({ type: DataType.DATE })
    ready_at: Date | null;

    /**
     * Six digits the vendor reads to the rider at the counter; the rider enters
     * it to record the pickup. Kept readable: the vendor sees it on the order.
     * Issued when a rider is assigned, cleared when unassigned.
     */
    @Column({ type: DataType.STRING(6) })
    pickup_code: string | null;

    @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
    pickup_code_attempts: number;

    /** Who recorded the pickup: 'rider' (with the code) or 'vendor' (handed over at the counter). */
    @Column({ type: DataType.STRING(10) })
    picked_up_by: 'rider' | 'vendor' | null;

    @Column({ type: DataType.DECIMAL(10, 2) })
    weight_g: number;

    @Column({ type: DataType.JSONB })
    dimensions_cm: { l: number; w: number; h: number };

    @CreatedAt
    @Column({ field: 'created_at' })
    created_at: Date;

    @UpdatedAt
    @Column({ field: 'updated_at' })
    updated_at: Date;

    @HasMany(() => ShipmentEventModel, {
        foreignKey: 'shipment_id',
        as: 'events',
    })
    events: ShipmentEventModel[];
}
