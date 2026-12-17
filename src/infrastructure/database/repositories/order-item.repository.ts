import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { BaseRepository } from './base.repository';
import { OrderItemModel, OrderModel } from '../models';
import { Op, Transaction } from 'sequelize';

/** Order statuses that still need the products they contain. */
/** Orders not yet finished: delivered, completed, cancelled and refunded are done. */
export const OPEN_ORDER_STATUSES = [
    'pending_payment',
    'paid',
    'confirmed',
    'processing',
    'ready_for_pickup',
    'shipped',
    'out_for_delivery',
];

@Injectable()
export class OrderItemRepository extends BaseRepository<OrderItemModel> {
    constructor(
        @InjectModel(OrderItemModel)
        private orderItemModel: typeof OrderItemModel,
    ) {
        super(orderItemModel);
    }

    async updateByOrderId(
        orderId: number,
        data: Partial<OrderItemModel>,
        transaction?: Transaction,
    ): Promise<[number, OrderItemModel[]]> {
        return this.orderItemModel.update(data as any, {
            where: { order_id: orderId },
            transaction,
            returning: true,
        });
    }

    async countOpenOrderItems(
        variantIds: number[],
        t: Transaction,
    ): Promise<number> {
        return this.orderItemModel.count({
            include: [
                {
                    model: OrderModel,
                    as: 'order',
                    where: {
                        // Every order not yet finished: deleting its product
                        // would leave it unfulfillable.
                        status: { [Op.in]: OPEN_ORDER_STATUSES },
                    },
                },
            ],
            where: {
                variant_id: {
                    [Op.in]: variantIds,
                },
            },
            transaction: t,
        });
    }
}
