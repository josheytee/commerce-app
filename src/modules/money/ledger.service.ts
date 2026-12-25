import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Op, QueryTypes, Transaction, WhereOptions, fn, literal } from 'sequelize';
import { assertRange, assertVendorStore, lagosDayEndDate, lagosDayStartDate, pushRange } from 'src/shared/listing/listing-query';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  commissionRateFor,
  LedgerEntryType,
  OrderModel,
  VendorLedgerEntryModel,
  VendorModel,
} from 'src/infrastructure';

import { koboStr, toKobo, vendorPartOf } from './financial-calculator';
import { availableAt, holdLabel, HoldUnit, loadSettlementSettings } from './settlement-settings';

const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => round2(n).toFixed(2);


export interface VendorBalance {
  vendor_id: number;
  currency: string;
  /** Can be requested as a payout now. */
  available: string;
  /** Delivered sales still in their hold period. */
  pending: string;
  /** available + pending. */
  total: string;
  commission_rate: number;
  /** Days in the hold for new earnings (see hold.unit). */
  hold_days: number;
  /** The hold for earnings credited from now on; entries already credited keep their own date. */
  hold: { unit: HoldUnit; days: number; label: string };
  /** The next pending earnings to become available, or null when nothing is pending. */
  next_release: { at: Date; amount: string } | null;
}

@Injectable()
export class LedgerService {
  constructor(private readonly sequelize: Sequelize) {}

  /**
   * Credit the vendor's share of a delivered (or picked-up) order. Called
   * when the order first reaches delivered or completed; idempotent.
   */
  async creditSale(order: OrderModel, t: Transaction): Promise<void> {
    const existing = await VendorLedgerEntryModel.findOne({
      where: { order_id: order.id, type: LedgerEntryType.SALE },
      transaction: t,
    });
    if (existing) return;
    // The vendor's earnings recorded on the order, less any part refunded
    const received = toKobo(order.amount_paid) - toKobo(order.amount_refunded);
    const amount = vendorPartOf(order, received);
    if (!(amount > 0)) return;
    await VendorLedgerEntryModel.create(
      {
        vendor_id: order.vendor_id,
        type: LedgerEntryType.SALE,
        amount: koboStr(amount),
        currency: order.currency ?? 'NGN',
        order_id: order.id,
        available_at: availableAt(new Date(), await loadSettlementSettings(t)),
        description: `Order ${order.order_reference}`,
      } as any,
      { transaction: t },
    );
  }

  /**
   * A refund given after the sale was credited: take back the vendor's
   * share. In the sale's hold period it reduces the pending balance.
   * Refunds before delivery need nothing (nothing was credited yet).
   */
  async debitRefund(order: OrderModel, refundId: number, refundAmount: number, t: Transaction): Promise<void> {
    const sale = await VendorLedgerEntryModel.findOne({
      where: { order_id: order.id, type: LedgerEntryType.SALE },
      transaction: t,
    });
    if (!sale) return;
    const amount = vendorPartOf(order, toKobo(refundAmount));
    if (!(amount > 0)) return;
    const now = new Date();
    await VendorLedgerEntryModel.create(
      {
        vendor_id: order.vendor_id,
        type: LedgerEntryType.REFUND,
        amount: koboStr(-amount),
        currency: order.currency ?? 'NGN',
        order_id: order.id,
        refund_id: refundId,
        available_at: sale.available_at > now ? sale.available_at : now,
        description: `Refund on order ${order.order_reference}`,
      } as any,
      { transaction: t },
    );
  }

  /** Reserve (negative) or return (positive) payout money; immediate. */
  async payoutEntry(
    vendorId: number,
    payoutId: number,
    type: LedgerEntryType.PAYOUT | LedgerEntryType.PAYOUT_REVERSAL,
    amount: number,
    description: string,
    t: Transaction,
  ): Promise<void> {
    await VendorLedgerEntryModel.create(
      {
        vendor_id: vendorId,
        type,
        amount: money(type === LedgerEntryType.PAYOUT ? -Math.abs(amount) : Math.abs(amount)),
        payout_id: payoutId,
        available_at: new Date(),
        description,
      } as any,
      { transaction: t },
    );
  }

  async balance(vendorId: number, t?: Transaction): Promise<VendorBalance> {
    const vendor = await VendorModel.findByPk(vendorId, { paranoid: false, transaction: t });
    if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
    const [row] = (await VendorLedgerEntryModel.findAll({
      where: { vendor_id: vendorId },
      attributes: [
        [fn('COALESCE', fn('SUM', literal(`CASE WHEN "available_at" <= NOW() THEN "amount" ELSE 0 END`)), 0), 'available'],
        [fn('COALESCE', fn('SUM', literal(`CASE WHEN "available_at" > NOW() THEN "amount" ELSE 0 END`)), 0), 'pending'],
      ],
      raw: true,
      transaction: t,
    })) as any[];
    const available = Number(row?.available ?? 0);
    const pending = Number(row?.pending ?? 0);
    const next = (await VendorLedgerEntryModel.findAll({
      where: { vendor_id: vendorId, available_at: { [Op.gt]: literal('NOW()') } },
      attributes: ['available_at', [fn('SUM', literal('"amount"')), 'amount']],
      group: ['available_at'],
      order: [['available_at', 'ASC']],
      limit: 1,
      raw: true,
      transaction: t,
    })) as any[];
    const { hold } = await loadSettlementSettings(t);
    return {
      vendor_id: vendorId,
      currency: 'NGN',
      available: money(available),
      pending: money(pending),
      total: money(available + pending),
      commission_rate: commissionRateFor(vendor),
      hold_days: hold.days,
      hold: { ...hold, label: holdLabel(hold) },
      next_release: next[0] ? { at: new Date(next[0].available_at), amount: money(Number(next[0].amount)) } : null,
    };
  }

  async entries(vendorId: number, page = 1, limit = 50, f: LedgerFilter = {}) {
    assertRange(f);
    const where: WhereOptions = { vendor_id: vendorId };
    if (f.type?.length) Object.assign(where, { type: f.type });
    if (f.state === 'available') Object.assign(where, { available_at: { [Op.lte]: new Date() } });
    if (f.state === 'pending') Object.assign(where, { available_at: { [Op.gt]: new Date() } });
    const created: Record<symbol, Date> = {};
    if (f.from) created[Op.gte] = lagosDayStartDate(f.from);
    if (f.to) created[Op.lt] = lagosDayEndDate(f.to);
    if (f.from || f.to) Object.assign(where, { created_at: created });
    const { rows, count } = await VendorLedgerEntryModel.findAndCountAll({
      where,
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    return { items: rows, meta: pageMeta(page, limit, count) };
  }

  /**
   * Ledger totals for a period (entries recorded in it), by currency, and
   * payouts requested in it by status. With a store, only that store's sale
   * and refund entries count: payouts and adjustments are vendor-wide.
   */
  async earningsSummary(vendorId: number, q: { from?: string; to?: string; store_id?: number }) {
    assertRange(q);
    await assertVendorStore(vendorId, q.store_id);
    const r: Record<string, unknown> = { vendorId };
    const where = [`e."vendor_id" = :vendorId`];
    pushRange(where, r, `e."created_at"`, q, 'created');
    if (q.store_id) {
      where.push(`e."type" IN ('sale', 'refund') AND o."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    const totals = await this.sequelize.query<Record<string, string>>(
      `SELECT e."currency",
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'sale'), 0) AS sales,
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'refund'), 0) AS refunds,
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'adjustment'), 0) AS adjustments,
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" IN ('payout', 'payout_reversal')), 0) AS payouts,
              COALESCE(SUM(e."amount"), 0) AS net,
              COUNT(*)::int AS entries
         FROM "vendor_ledger_entries" e
         LEFT JOIN "orders" o ON o."id" = e."order_id"
        WHERE ${where.join(' AND ')}
        GROUP BY e."currency"
        ORDER BY e."currency"`,
      { replacements: r, type: QueryTypes.SELECT },
    );

    let payouts: Array<{ status: string; currency: string; count: number; amount: number }> = [];
    if (!q.store_id) {
      const pr: Record<string, unknown> = { vendorId };
      const pw = [`p."vendor_id" = :vendorId`];
      pushRange(pw, pr, `p."created_at"`, q, 'created');
      const rows = await this.sequelize.query<{ status: string; currency: string; count: number; amount: string }>(
        `SELECT p."status", p."currency", COUNT(*)::int AS count, COALESCE(SUM(p."amount"), 0) AS amount
           FROM "vendor_payouts" p
          WHERE ${pw.join(' AND ')}
          GROUP BY p."status", p."currency"
          ORDER BY p."status", p."currency"`,
        { replacements: pr, type: QueryTypes.SELECT },
      );
      payouts = rows.map((p) => ({ status: p.status, currency: p.currency, count: p.count, amount: round2(Number(p.amount)) }));
    }

    return {
      from: q.from ?? null,
      to: q.to ?? null,
      totals: totals.map((t) => ({
        currency: t.currency,
        sales: round2(Number(t.sales)),
        refunds: round2(Number(t.refunds)),
        adjustments: round2(Number(t.adjustments)),
        payouts: round2(Number(t.payouts)),
        net: round2(Number(t.net)),
        entries: Number(t.entries),
      })),
      payouts,
    };
  }

  /** Manual correction by a platform admin; audited. */
  async adjust(vendorId: number, amount: number, description: string, adminId: number) {
    if (!Number.isFinite(amount) || amount === 0) throw new BadRequestException('Amount must be non-zero');
    await this.sequelize.transaction(async (t) => {
      const vendor = await VendorModel.findByPk(vendorId, { paranoid: false, transaction: t, lock: t.LOCK.UPDATE });
      if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
      const entry = await VendorLedgerEntryModel.create(
        {
          vendor_id: vendorId,
          type: LedgerEntryType.ADJUSTMENT,
          amount: money(amount),
          available_at: new Date(),
          description,
          created_by: adminId,
        } as any,
        { transaction: t },
      );
      await AuditLogModel.create(
        {
          user_id: adminId,
          action: 'vendor.ledger_adjustment',
          entity: 'vendor',
          entity_id: vendorId,
          new_values: { entry_id: entry.id, amount: entry.amount, description },
        } as any,
        { transaction: t },
      );
    });
    return this.balance(vendorId);
  }
}

/** Paging info in the shape the response interceptor reports. */
export interface LedgerFilter {
  type?: string[];
  state?: 'available' | 'pending';
  from?: string;
  to?: string;
}

export function pageMeta(page: number, limit: number, total: number) {
  return { currentPage: page, totalPages: Math.ceil(total / limit), totalItems: total, itemsPerPage: limit };
}
