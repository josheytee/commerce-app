import { Sequelize } from 'sequelize-typescript';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { BaseRepository } from './base.repository';
import {
    CartItemModel,
    CartModel,
    ProductModel,
    ProductVariantModel,
    ServiceBookingModel,
    StoreModel,
    VendorModel,
} from '../models';
import { CartStatusEnum } from 'src/shared';
import { Transaction } from 'sequelize';

@Injectable()
export class CartRepository extends BaseRepository<CartModel> {
    constructor(
        @InjectModel(CartModel)
        private cartModel: typeof CartModel,
    ) {
        super(cartModel);
    }

    async findByCustomerId(customerId: number) {
        return await this.findOne({ where: { customer_id: customerId } });
    }

    /**
     * Lock the cart row for update. Use inside a transaction to serialize
     * concurrent checkout attempts on the same cart.
     *
     * Deliberately has no includes — Postgres forbids FOR UPDATE across
     * outer joins.
     */
    async lockActiveCart(
        customerId: number,
        transaction?: Transaction,
    ): Promise<CartModel | null> {
        return this.findOne({
            where: { customer_id: customerId, status: CartStatusEnum.ACTIVE },
            // The same cart findActiveCart returns (see activeCartId)
            order: [['id', 'DESC']],
            lock: transaction?.LOCK.UPDATE,
            transaction,
        });
    }

    /**
     * The customer's active cart, found without includes so an empty cart is
     * found too. Newest first: older duplicates (from before this lookup was
     * shared) are ignored by every path alike.
     */
    async activeCartId(customerId: number, transaction?: Transaction): Promise<number | null> {
        const cart = await this.model.findOne({
            where: { customer_id: customerId, status: CartStatusEnum.ACTIVE },
            attributes: ['id'],
            order: [['id', 'DESC']],
            transaction,
        });
        return cart?.id ?? null;
    }
    //   async findActiveCart(
    //     customerId: number,
    //     transaction?: Transaction,
    //   ): Promise<CartModel | null> {
    //     return this.findOne({
    //       where: { customer_id: customerId, status: CartStatusEnum.ACTIVE },
    //       transaction,
    //     });
    //   }
    /** The active cart with its items; an empty cart comes back with items: []. */
    async findActiveCart(customerId: number, transaction?: Transaction) {
        const id = await this.activeCartId(customerId, transaction);
        if (!id) return null;
        const cart = await this.model.findOne({
            where: { id },
            include: [
                {
                    model: CartItemModel,
                    as: 'items',
                    required: false,
                    include: [
                        // 'variant',
                        {
                            model: StoreModel,
                            as: 'store',
                            required: false,
                            attributes: ['id', 'name', 'slug'],
                            include: [
                                {
                                    model: VendorModel,
                                    as: 'vendor',
                                    required: false,
                                    attributes: ['id', 'business_name', 'slug'],
                                },
                            ],
                        },
                        {
                            model: ProductVariantModel,
                            as: 'variant',
                            required: true,
                            // The vendor's cost is theirs alone, never the shopper's.
                            attributes: { exclude: ['cost_price'] },
                            include: [
                                {
                                    model: ProductModel,
                                    as: 'product',
                                    required: false,
                                    attributes: [
                                        'id', 'name', 'slug', 'product_type', 'min_variant_price', 'max_variant_price',
                                        // The product's main image, for the cart line
                                        [Sequelize.literal(`(SELECT m."url" FROM "media" m WHERE m."entity_type" = 'product'
                                            AND m."entity_id" = "items->variant->product"."id" AND m."type" IN ('product_image', 'product_gallery')
                                            ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1)`), 'image_url'],
                                    ],
                                },
                            ],
                        },
                        {
                            // Services: the slot this line holds.
                            model: ServiceBookingModel,
                            as: 'service_booking',
                            required: false,
                            attributes: ['id', 'booking_date', 'start_time', 'end_time', 'status', 'held_until', 'notes'],
                        },
                    ],
                },
            ],
            transaction,
        });
        if (cart) return cart;
        // No line matched the item includes: the cart is empty.
        const empty = await this.model.findByPk(id, { transaction });
        empty?.setDataValue('items' as any, [] as any);
        return empty;
    }
}
