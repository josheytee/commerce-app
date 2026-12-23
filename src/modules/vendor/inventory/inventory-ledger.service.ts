import { Injectable, Logger } from '@nestjs/common';
import { Transaction } from 'sequelize';
import {
  InventoryModel,
  InventoryMovementModel,
  OrderItemModel,
  ProductModel,
  ProductVariantModel,
} from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import {
  InventoryActorTypeEnum,
  InventoryMovementTypeEnum as T,
} from 'src/shared';

export interface StockSnapshot {
  stock: number;
  reserved: number;
}

export interface MovementActor {
  type: InventoryActorTypeEnum;
  id?: number | null;
}

export interface MovementContext {
  type: T;
  reason?: string | null;
  note?: string | null;
  orderId?: number | null;
  orderItemId?: number | null;
  reservationId?: number | null;
  actor?: MovementActor;
}

export const SYSTEM_ACTOR: MovementActor = {
  type: InventoryActorTypeEnum.SYSTEM,
  id: null,
};

export const customerActor = (customerId?: number | null): MovementActor => ({
  type: InventoryActorTypeEnum.CUSTOMER,
  id: customerId ?? null,
});

export const vendorUserActor = (userId?: number | null): MovementActor => ({
  type: InventoryActorTypeEnum.VENDOR_USER,
  id: userId ?? null,
});

/** Movements that change what is physically held; holds come and go too often to alert on. */
// Not INITIAL_STOCK: creating a product with a few units is not news to its vendor.
const STOCK_MOVEMENTS = new Set<T>([
  T.MANUAL_ADDITION,
  T.MANUAL_DEDUCTION,
  T.STOCK_CORRECTION,
  T.SALE,
  T.SALE_REVERSAL,
  T.CUSTOMER_RETURN,
]);

/**
 * The stock history. Every change to a variant's stock on hand or reserved
 * quantity is recorded here, in the transaction that makes it:
 *
 *   const before = snapshot(inv);
 *   await inv.update({ ... }, { transaction: t });
 *   await ledger.record(inv, before, { type, actor, ... }, t);
 *
 * Also sends the vendor one low-stock email per dip below the threshold.
 */
@Injectable()
export class InventoryLedgerService {
  private readonly logger = new Logger(InventoryLedgerService.name);

  constructor(private readonly notifications: NotificationService) {}

  snapshot(inv: InventoryModel): StockSnapshot {
    return {
      stock: Number(inv.stock_quantity ?? 0),
      reserved: Number(inv.reserved_quantity ?? 0),
    };
  }

  /**
   * Record the change from `before` to the inventory row's current figures.
   * Nothing is written when neither figure moved.
   */
  async record(
    inv: InventoryModel,
    before: StockSnapshot,
    ctx: MovementContext,
    t?: Transaction,
  ): Promise<InventoryMovementModel | null> {
    const after = this.snapshot(inv);
    if (after.stock === before.stock && after.reserved === before.reserved)
      return null;

    const variant = await ProductVariantModel.findByPk(inv.variant_id, {
      attributes: [
        'id',
        'product_id',
        'vendor_id',
        'store_id',
        'variant_name',
        'sku',
      ],
      include: [
        {
          model: ProductModel,
          as: 'product',
          attributes: ['id', 'name', 'product_type'],
          paranoid: false,
        },
      ],
      paranoid: false,
      transaction: t,
    });
    if (!variant) {
      // Can't attribute it to a vendor; the change itself still stands.
      this.logger.error(
        `Inventory ${inv.id}: variant ${inv.variant_id} missing, movement not recorded`,
      );
      return null;
    }
    // Services are booked, not stocked; downloads are unlimited. Neither has a stock history.
    const productType = (variant as any).product?.product_type as
      | string
      | undefined;
    if (productType === 'service' || productType === 'digital') return null;

    let orderId = ctx.orderId ?? null;
    let orderItemId = ctx.orderItemId ?? null;
    if (ctx.reservationId && !orderId) {
      const item = await OrderItemModel.findOne({
        where: { inventory_reservation_id: ctx.reservationId },
        attributes: ['id', 'order_id'],
        transaction: t,
      });
      if (item) {
        orderId = item.order_id;
        orderItemId = orderItemId ?? item.id;
      }
    }

    const actor = ctx.actor ?? SYSTEM_ACTOR;
    const movement = await InventoryMovementModel.create(
      {
        inventory_id: inv.id ?? null,
        variant_id: variant.id,
        product_id: variant.product_id,
        vendor_id: variant.vendor_id,
        store_id: variant.store_id ?? null,
        movement_type: ctx.type,
        stock_before: before.stock,
        stock_change: after.stock - before.stock,
        stock_after: after.stock,
        reserved_before: before.reserved,
        reserved_change: after.reserved - before.reserved,
        reserved_after: after.reserved,
        reason: ctx.reason ?? null,
        note: ctx.note ?? null,
        order_id: orderId,
        order_item_id: orderItemId,
        reservation_id: ctx.reservationId ?? null,
        actor_type: actor.type,
        actor_id: actor.id ?? null,
      } as any,
      { transaction: t },
    );

    if (STOCK_MOVEMENTS.has(ctx.type)) {
      await this.lowStockAlert(inv, variant, t);
    }
    return movement;
  }

  /**
   * One email when available stock falls to the threshold or below; the
   * flag clears only when stock is added back above it. Holds don't count
   * as recovery, so carts coming and going don't re-send it.
   */
  private async lowStockAlert(
    inv: InventoryModel,
    variant: ProductVariantModel & { product?: ProductModel },
    t?: Transaction,
  ): Promise<void> {
    const threshold = inv.low_stock_threshold;
    if (
      threshold === null ||
      threshold === undefined ||
      inv.track_quantity === false
    )
      return;
    const type = variant.product?.product_type as string | undefined;
    if (type === 'digital' || type === 'service') return;

    const available = Math.max(
      0,
      Number(inv.stock_quantity) - Number(inv.reserved_quantity),
    );
    const notified = inv.low_stock_notified_at;

    if (available > Number(threshold)) {
      if (notified)
        await inv.update({ low_stock_notified_at: null } as any, {
          transaction: t,
        });
      return;
    }
    if (notified) return;

    const now = new Date();
    await inv.update({ low_stock_notified_at: now } as any, { transaction: t });
    const vendorApp = process.env.VENDOR_APP_URL;
    await this.notifications.toVendor(
      variant.vendor_id,
      'vendor.low_stock',
      {
        product_name: variant.product?.name ?? `Product ${variant.product_id}`,
        variant_name: variant.variant_name ?? null,
        sku: variant.sku ?? null,
        available,
        threshold: Number(threshold),
        url: vendorApp
          ? `${vendorApp}/inventory?status=${available > 0 ? 'low_stock' : 'out_of_stock'}`
          : undefined,
      },
      // One email per dip: the dip starts at `now`
      `vendor.low_stock:variant:${variant.id}:${now.getTime()}`,
      t,
    );
  }
}
