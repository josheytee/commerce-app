import { Injectable } from '@nestjs/common';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { OrderStatusEnum } from 'src/shared';
import { assertVendorStore } from 'src/shared/listing/listing-query';
import { VENDOR_EARNINGS_SQL } from 'src/modules/money/financial-calculator';

/**
 * Orders the customer paid for that still stand: not unpaid, failed,
 * cancelled or fully refunded.
 */
export const SOLD_STATUSES: OrderStatusEnum[] = [
  OrderStatusEnum.PAID,
  OrderStatusEnum.CONFIRMED,
  OrderStatusEnum.PROCESSING,
  OrderStatusEnum.READY_FOR_PICKUP,
  OrderStatusEnum.OUT_FOR_DELIVERY,
  OrderStatusEnum.DELIVERED,
  OrderStatusEnum.COMPLETED,
  OrderStatusEnum.PARTIALLY_REFUNDED,
];

/** Days are Lagos days (WAT, no daylight saving). */
const TZ = 'Africa/Lagos';

// What a sale is worth, valued as the ledger values it (LedgerService.creditSale):
// what the customer paid, less refunds; the vendor keeps their recorded
// earnings' share of it (financial-calculator vendorPartOf).
const SALES = `(o.amount_paid - o.amount_refunded)`;
const VENDOR_SHARE = `${SALES} * GREATEST(0, LEAST(o.total_amount, ${VENDOR_EARNINGS_SQL}) / NULLIF(o.total_amount, 0))`;

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface SalesDay {
  /** YYYY-MM-DD, Lagos time. */
  date: string;
  orders: number;
  sales: number;
}

export interface SalesReport {
  days: number;
  from: string;
  to: string;
  currency: string;
  totals: { orders: number; sales: number; average_order_value: number };
  /** The same number of days just before `from`, to compare against. */
  previous: { orders: number; sales: number };
  daily: SalesDay[];
  top_products: Array<{ product_id: number | null; name: string; quantity: number; sales: number }>;
}

@Injectable()
export class VendorSalesService {
  constructor(private readonly sequelize: Sequelize) {}

  /**
   * Order counts by status (every order), and money over sold orders only.
   * Earnings here are an estimate of what the ledger will credit; the
   * ledger (GET vendors/:id/balance) is what is actually owed.
   */
  async stats(vendorId: number): Promise<Record<string, number>> {
    const rows = await this.sequelize.query<{ status: string; n: number; sales: string; vendor_share: string }>(
      `SELECT o.status, count(*)::int AS n,
              coalesce(sum(${SALES}), 0) AS sales,
              coalesce(sum(${VENDOR_SHARE}), 0) AS vendor_share
         FROM orders o
        WHERE o.vendor_id = :vendorId
        GROUP BY o.status`,
      { replacements: { vendorId }, type: QueryTypes.SELECT },
    );

    const stats: Record<string, number> = { total_orders: 0, sold_orders: 0 };
    for (const s of Object.values(OrderStatusEnum)) stats[s] = 0;
    let sales = 0;
    let share = 0;
    for (const r of rows) {
      stats[r.status] = r.n;
      stats.total_orders += r.n;
      if (SOLD_STATUSES.includes(r.status as OrderStatusEnum)) {
        stats.sold_orders += r.n;
        sales += Number(r.sales);
        share += Number(r.vendor_share);
      }
    }
    stats.total_revenue = round2(sales);
    stats.net_earnings = round2(share);
    stats.platform_fees = round2(sales - share);
    stats.average_order_value = stats.sold_orders ? round2(sales / stats.sold_orders) : 0;
    return stats;
  }

  /** Sold orders per day over the last `days` days (today included), and the best sellers; optionally one store. */
  async sales(vendorId: number, days: number, storeId?: number): Promise<SalesReport> {
    await assertVendorStore(vendorId, storeId);
    const replacements = { vendorId, days, sold: SOLD_STATUSES, tz: TZ, storeId: storeId ?? null };
    // Sold orders from the start of the previous period, with their Lagos day.
    const sold = `
      WITH bounds AS (SELECT (now() AT TIME ZONE :tz)::date AS today),
      sold AS (
        SELECT o.id, (coalesce(o.paid_at, o.created_at) AT TIME ZONE :tz)::date AS day,
               ${SALES} AS sales, o.currency
          FROM orders o, bounds b
         WHERE o.vendor_id = :vendorId
           AND (CAST(:storeId AS integer) IS NULL OR o.store_id = :storeId)
           AND o.status IN (:sold)
           AND coalesce(o.paid_at, o.created_at) >= ((b.today - (2 * :days - 1))::timestamp AT TIME ZONE :tz)
      )`;

    const daily = await this.sequelize.query<{ date: string; orders: number; sales: string }>(
      `${sold}
       SELECT d.day::date::text AS date, count(s.id)::int AS orders, coalesce(sum(s.sales), 0) AS sales
         FROM bounds b,
              generate_series(b.today - (:days - 1), b.today, interval '1 day') AS d(day)
         LEFT JOIN sold s ON s.day = d.day::date
        GROUP BY d.day
        ORDER BY d.day`,
      { replacements, type: QueryTypes.SELECT },
    );

    const [summary] = await this.sequelize.query<{ prev_orders: number; prev_sales: string; currency: string | null }>(
      `${sold}
       SELECT count(*) FILTER (WHERE s.day < b.today - (:days - 1))::int AS prev_orders,
              coalesce(sum(s.sales) FILTER (WHERE s.day < b.today - (:days - 1)), 0) AS prev_sales,
              mode() WITHIN GROUP (ORDER BY s.currency) AS currency
         FROM bounds b LEFT JOIN sold s ON true`,
      { replacements, type: QueryTypes.SELECT },
    );

    // Units still sold (less refunded and cancelled ones), by product.
    const top = await this.sequelize.query<{ product_id: number | null; name: string; quantity: number; sales: string }>(
      `${sold},
      lines AS (
        SELECT pv.product_id,
               coalesce(p.name, oi.product_variant_snapshot -> 'product' ->> 'name', 'Item') AS name,
               (oi.quantity - oi.refunded_quantity - oi.cancelled_quantity) AS qty,
               oi.unit_price
          FROM sold s
          JOIN bounds b ON s.day >= b.today - (:days - 1)
          JOIN order_items oi ON oi.order_id = s.id
          LEFT JOIN product_variants pv ON pv.id = oi.variant_id
          LEFT JOIN products p ON p.id = pv.product_id
      )
      SELECT product_id, min(name) AS name, sum(qty)::int AS quantity, sum(qty * unit_price) AS sales
        FROM lines
       WHERE qty > 0
       GROUP BY product_id, CASE WHEN product_id IS NULL THEN name END
       ORDER BY quantity DESC, sales DESC
       LIMIT 5`,
      { replacements, type: QueryTypes.SELECT },
    );

    const series = daily.map((d) => ({ date: d.date, orders: d.orders, sales: round2(Number(d.sales)) }));
    const orders = series.reduce((n, d) => n + d.orders, 0);
    const total = round2(series.reduce((n, d) => n + d.sales, 0));
    return {
      days,
      from: series[0]?.date,
      to: series[series.length - 1]?.date,
      currency: summary?.currency ?? 'NGN',
      totals: { orders, sales: total, average_order_value: orders ? round2(total / orders) : 0 },
      previous: { orders: summary?.prev_orders ?? 0, sales: round2(Number(summary?.prev_sales ?? 0)) },
      daily: series,
      top_products: top.map((t) => ({
        product_id: t.product_id,
        name: t.name,
        quantity: t.quantity,
        sales: round2(Number(t.sales)),
      })),
    };
  }
}
