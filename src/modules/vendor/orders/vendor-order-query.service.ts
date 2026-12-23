import { Injectable } from '@nestjs/common';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { OrderItemModel, OrderModel, ProductVariantModel } from 'src/infrastructure';
import { pageMeta } from 'src/modules/money/ledger.service';
import { OrderStatusEnum } from 'src/shared';
import { assertRange, assertVendorStore, likePattern, pushRange } from 'src/shared/listing/listing-query';
import { VendorOrdersFilterDto, VendorOrdersQueryDto } from './dto/vendor-orders-query.dto';

/** The order-status groups behind the Orders page cards. Every status is in exactly one group. */
export const ORDER_STATUS_GROUPS: Record<string, OrderStatusEnum[]> = {
  unpaid: [OrderStatusEnum.PENDING_PAYMENT, OrderStatusEnum.PAYMENT_FAILED, OrderStatusEnum.FAILED],
  to_fulfil: [OrderStatusEnum.PAID, OrderStatusEnum.CONFIRMED, OrderStatusEnum.PROCESSING],
  ready_for_pickup: [OrderStatusEnum.READY_FOR_PICKUP],
  on_the_way: [OrderStatusEnum.SHIPPED, OrderStatusEnum.OUT_FOR_DELIVERY],
  completed: [OrderStatusEnum.DELIVERED, OrderStatusEnum.COMPLETED],
  cancelled_refunded: [OrderStatusEnum.CANCELLED, OrderStatusEnum.REFUNDED, OrderStatusEnum.PARTIALLY_REFUNDED],
};

const SORTS = { created_at: `o."created_at"`, total_amount: `o."total_amount"` } as const;

/**
 * Read side of a vendor's orders: the filtered page and the status counts.
 * The vendor comes from the route (checked by PermissionsGuard) and is in
 * every query; counting happens in SQL, never over a page.
 */
@Injectable()
export class VendorOrderQueryService {
  constructor(private readonly sequelize: Sequelize) {}

  private async filters(vendorId: number, q: VendorOrdersFilterDto & { status?: string[] }) {
    assertRange(q);
    await assertVendorStore(vendorId, q.store_id);
    const r: Record<string, unknown> = { vendorId };
    const where = [`o."vendor_id" = :vendorId`];
    if (q.store_id) {
      where.push(`o."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    if (q.status?.length) {
      where.push(`o."status" IN (:status)`);
      r.status = q.status;
    }
    if (q.fulfillment_mode?.length) {
      where.push(`o."fulfillment_mode" IN (:modes)`);
      r.modes = q.fulfillment_mode;
    }
    pushRange(where, r, `o."created_at"`, q, 'created');
    const search = q.search?.trim();
    if (search) {
      r.search = likePattern(search);
      where.push(`(o."order_reference" ILIKE :search
        OR o."customer_snapshot" ->> 'name' ILIKE :search
        OR o."customer_snapshot" ->> 'email' ILIKE :search
        OR o."customer_snapshot" ->> 'phone' ILIKE :search)`);
    }
    return { where: where.join(' AND '), r };
  }

  async list(vendorId: number, q: VendorOrdersQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const { where, r } = await this.filters(vendorId, q);
    const sort = SORTS[q.sort ?? 'created_at'];
    const dir = q.order === 'asc' ? 'ASC' : 'DESC';

    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "orders" o WHERE ${where}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const ids = await this.sequelize.query<{ id: number }>(
      `SELECT o."id" FROM "orders" o WHERE ${where}
        ORDER BY ${sort} ${dir}, o."id" ${dir} LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );

    const rows = ids.length
      ? await OrderModel.findAll({
          where: { id: ids.map((i) => i.id), vendor_id: vendorId },
          include: [
            {
              model: OrderItemModel,
              as: 'items',
              include: [{ model: ProductVariantModel, as: 'variant' }],
            },
          ],
        })
      : [];
    const byId = new Map(rows.map((o) => [o.id, o]));
    const items = ids.map((i) => byId.get(i.id)).filter((o): o is OrderModel => !!o);
    return { items, meta: pageMeta(page, limit, n) };
  }

  /** Orders matching the filters, by status and by card group. */
  async summary(vendorId: number, q: VendorOrdersFilterDto) {
    const { where, r } = await this.filters(vendorId, q);
    const rows = await this.sequelize.query<{ status: string; n: number }>(
      `SELECT o."status", count(*)::int AS n FROM "orders" o WHERE ${where} GROUP BY o."status"`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const by_status: Record<string, number> = {};
    for (const s of Object.values(OrderStatusEnum)) by_status[s] = 0;
    let total = 0;
    for (const row of rows) {
      by_status[row.status] = row.n;
      total += row.n;
    }
    const groups: Record<string, number> = {};
    for (const [key, statuses] of Object.entries(ORDER_STATUS_GROUPS)) {
      groups[key] = statuses.reduce((sum, s) => sum + (by_status[s] ?? 0), 0);
    }
    return { total, by_status, groups };
  }
}
