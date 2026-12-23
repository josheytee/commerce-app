import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  InventoryModel,
  OrderItemModel,
  OrderModel,
  ProductModel,
  ProductVariantModel,
} from 'src/infrastructure';
import {
  InventoryMovementTypeEnum as MovementType,
  StockAdjustmentReasonEnum as Reason,
  StockAdjustmentTypeEnum as AdjustType,
} from 'src/shared';
import {
  InventoryLedgerService,
  vendorUserActor,
} from './inventory-ledger.service';
import {
  StockAdjustmentDto,
  StockThresholdDto,
} from './dto/vendor-inventory.dto';
import {
  DIGITAL_TYPES,
  PHYSICAL_TYPES,
  VendorInventoryQueryService,
} from './vendor-inventory-query.service';

/** Which way each reason may move stock. */
export const REASONS_BY_TYPE: Record<AdjustType, Reason[]> = {
  [AdjustType.INCREASE]: [
    Reason.NEW_STOCK,
    Reason.RETURNED,
    Reason.CORRECTION,
    Reason.OTHER,
  ],
  [AdjustType.DECREASE]: [
    Reason.DAMAGED,
    Reason.LOST,
    Reason.CORRECTION,
    Reason.OTHER,
  ],
  [AdjustType.SET]: [Reason.CORRECTION, Reason.OTHER],
};

const MAX_STOCK = 2_000_000_000;

/** New stock on hand for an adjustment, before the reserved check. Pure, for tests. */
export function adjustedStock(
  current: number,
  type: AdjustType,
  quantity: number,
): number {
  switch (type) {
    case AdjustType.INCREASE:
      return current + quantity;
    case AdjustType.DECREASE:
      return current - quantity;
    case AdjustType.SET:
      return quantity;
  }
}

export function movementTypeFor(
  type: AdjustType,
  reason: Reason,
): MovementType {
  if (type === AdjustType.SET) return MovementType.STOCK_CORRECTION;
  if (type === AdjustType.DECREASE) return MovementType.MANUAL_DEDUCTION;
  return reason === Reason.RETURNED
    ? MovementType.CUSTOMER_RETURN
    : MovementType.MANUAL_ADDITION;
}

/**
 * Vendor stock adjustments and low-stock thresholds. Each runs in one
 * transaction with the stock row locked (FOR UPDATE), so concurrent
 * adjustments and sales queue instead of overwriting each other, and each
 * stock change is recorded in the movement history in that transaction.
 */
@Injectable()
export class InventoryAdjustmentService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly ledger: InventoryLedgerService,
    private readonly query: VendorInventoryQueryService,
  ) {}

  async adjust(
    vendorId: number,
    variantId: number,
    dto: StockAdjustmentDto,
    userId: number,
  ) {
    if (dto.type !== AdjustType.SET && dto.quantity < 1) {
      throw new BadRequestException('Quantity must be at least 1');
    }
    if (!REASONS_BY_TYPE[dto.type].includes(dto.reason)) {
      throw new BadRequestException(
        `"${dto.reason}" can't be used to ${dto.type === AdjustType.SET ? 'set' : dto.type} stock`,
      );
    }
    if (dto.order_id && dto.reason !== Reason.RETURNED) {
      throw new BadRequestException('order_id is only for returned goods');
    }

    const movement = await this.sequelize.transaction(async (t) => {
      const variant = await this.physicalVariant(vendorId, variantId, t);
      const inv = await this.lockStockRow(variant.id, t);
      const current = Number(inv.stock_quantity);
      const reserved = Number(inv.reserved_quantity);

      if (
        dto.expected_stock_on_hand !== undefined &&
        dto.expected_stock_on_hand !== current
      ) {
        throw new ConflictException(
          `Stock changed while you were editing: it is now ${current} (you saw ${dto.expected_stock_on_hand}). Check the new figure and try again.`,
        );
      }

      const next = adjustedStock(current, dto.type, dto.quantity);
      if (next === current) {
        throw new BadRequestException(`Stock on hand is already ${current}`);
      }
      if (next < reserved) {
        throw new BadRequestException(
          next < 0
            ? `You can't remove ${dto.quantity}: only ${current} on hand`
            : `Stock on hand can't go below ${reserved}: ${reserved} unit(s) are reserved by open orders`,
        );
      }
      if (next > MAX_STOCK)
        throw new BadRequestException(
          'That is more stock than can be recorded',
        );

      let orderId: number | null = null;
      if (dto.order_id) {
        const order = await OrderModel.findOne({
          where: { id: dto.order_id, vendor_id: vendorId },
          attributes: ['id'],
          transaction: t,
        });
        const line = order
          ? await OrderItemModel.findOne({
              where: { order_id: order.id, variant_id: variant.id },
              attributes: ['id'],
              transaction: t,
            })
          : null;
        if (!line)
          throw new BadRequestException(
            'That order does not include this item',
          );
        orderId = order!.id;
      }

      const before = this.ledger.snapshot(inv);
      await inv.update({ stock_quantity: next } as any, { transaction: t });
      return this.ledger.record(
        inv,
        before,
        {
          type: movementTypeFor(dto.type, dto.reason),
          reason: dto.reason,
          note: dto.note?.trim() || null,
          orderId,
          actor: vendorUserActor(userId),
        },
        t,
      );
    });

    const [item, recorded] = await Promise.all([
      this.query.row(vendorId, variantId),
      this.query.movements(
        vendorId,
        { page: 1, limit: 1 } as any,
        movement!.id,
      ),
    ]);
    return { item, movement: recorded.items[0] };
  }

  async setThreshold(
    vendorId: number,
    variantId: number,
    dto: StockThresholdDto,
  ) {
    await this.sequelize.transaction(async (t) => {
      const variant = await this.physicalVariant(vendorId, variantId, t);
      const inv = await this.lockStockRow(variant.id, t);
      const threshold = dto.low_stock_threshold;
      const available = Math.max(
        0,
        Number(inv.stock_quantity) - Number(inv.reserved_quantity),
      );
      await inv.update(
        {
          low_stock_threshold: threshold,
          // A raised bar the stock is above again: a later dip alerts afresh
          ...(threshold === null || available > threshold
            ? { low_stock_notified_at: null }
            : {}),
        } as any,
        { transaction: t },
      );
    });
    return this.query.row(vendorId, variantId);
  }

  /** The vendor's live physical variant; 404 for anyone else's, 400 for downloads. */
  private async physicalVariant(
    vendorId: number,
    variantId: number,
    t: Transaction,
  ) {
    const variant = await ProductVariantModel.findOne({
      where: { id: variantId, vendor_id: vendorId },
      include: [
        {
          model: ProductModel,
          as: 'product',
          attributes: ['id', 'vendor_id', 'product_type'],
          required: true,
        },
      ],
      transaction: t,
    });
    const product = (variant as any)?.product as ProductModel | undefined;
    if (!variant || !product || product.vendor_id !== vendorId) {
      throw new NotFoundException('Variant not found');
    }
    if (DIGITAL_TYPES.includes(product.product_type)) {
      throw new BadRequestException(
        'Downloads have unlimited stock: there is nothing to adjust',
      );
    }
    if (!PHYSICAL_TYPES.includes(product.product_type))
      throw new NotFoundException('Variant not found');
    return variant;
  }

  /** The variant's stock row, created at zero if it has none, locked for this transaction. */
  private async lockStockRow(
    variantId: number,
    t: Transaction,
  ): Promise<InventoryModel> {
    await InventoryModel.findOrCreate({
      where: { variant_id: variantId },
      defaults: {
        variant_id: variantId,
        stock_quantity: 0,
        reserved_quantity: 0,
      } as any,
      transaction: t,
    });
    return (await InventoryModel.findOne({
      where: { variant_id: variantId },
      lock: t.LOCK.UPDATE,
      transaction: t,
    }))!;
  }
}
