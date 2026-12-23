import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { InventoryModel } from 'src/infrastructure';
import { BaseRepository } from './base.repository';
import { Transaction } from 'sequelize';

/**
 * Stock rows. Changes to stock_quantity / reserved_quantity go through
 * InventoryService, InventoryReservationService or InventoryAdjustmentService,
 * which record each one in inventory_movements; don't add raw increment or
 * update helpers here.
 */
@Injectable()
export class InventoryRepository extends BaseRepository<InventoryModel> {
    constructor(
        @InjectModel(InventoryModel)
        private inventoryModel: typeof InventoryModel,
    ) {
        super(inventoryModel);
    }

    async findByVariantId(
        variantId: number,
        transaction?: Transaction,
    ): Promise<InventoryModel> {
        return this.inventoryModel.findOne({
            where: { variant_id: variantId },
            transaction,
        });
    }

    /**
     * Find-or-create semantics for "set initial stock" during updates.
     * Returns [instance, created].
     */
    async findOrCreateForVariant(
        variantId: number,
        // storeId: number,
        quantity: number,
        t?: Transaction,
    ): Promise<[InventoryModel, boolean]> {
        return this.model.findOrCreate({
            where: { variant_id: variantId },
            defaults: {
                variant_id: variantId,
                // store_id: storeId,
                stock_quantity: quantity,
                reserved_quantity: 0,
            } as any,
            transaction: t,
            returning: true,
        });
    }
}
