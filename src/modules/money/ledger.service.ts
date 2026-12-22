import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Transaction, fn, literal } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  commissionRateFor,
  LedgerEntryType,
  OrderModel,
  VendorLedgerEntryModel,
  VendorModel,
} from 'src/infrastructure';

const DAY = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => round2(n).toFixed(2);

/** PAYOUT_HOLD_DAYS (default 7): days after delivery before a sale can be paid out. */
export function payoutHoldDays(): number {
  const n = Number(process.env.PAYOUT_HOLD_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : 7;
}

/** The vendor's share of an order: everything paid except commission. */
function vendorShare(order: Pick<OrderModel, 'total_amount' | 'platform_fee'>): number {
  const total = Number(order.total_amount);
  if (!(total > 0)) return 0;
  return Math.max(0, (total - Number(order.platform_fee)) / total);
}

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
  hold_days: number;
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
    const received = Number(order.amount_paid) - Number(order.amount_refunded);
    const amount = round2(received * vendorShare(order));
    if (!(amount > 0)) return;
    await VendorLedgerEntryModel.create(
      {
        vendor_id: order.vendor_id,
        type: LedgerEntryType.SALE,
        amount: money(amount),
        currency: order.currency ?? 'NGN',
        order_id: order.id,
        available_at: new Date(Date.now() + payoutHoldDays() * DAY),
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
    const amount = round2(refundAmount * vendorShare(order));
    if (!(amount > 0)) return;
    const now = new Date();
    await VendorLedgerEntryModel.create(
      {
        vendor_id: order.vendor_id,
        type: LedgerEntryType.REFUND,
        amount: money(-amount),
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
    return {
      vendor_id: vendorId,
      currency: 'NGN',
      available: money(available),
      pending: money(pending),
      total: money(available + pending),
      commission_rate: commissionRateFor(vendor),
      hold_days: payoutHoldDays(),
    };
  }

  async entries(vendorId: number, page = 1, limit = 50) {
    const { rows, count } = await VendorLedgerEntryModel.findAndCountAll({
      where: { vendor_id: vendorId },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    return { items: rows, meta: pageMeta(page, limit, count) };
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
export function pageMeta(page: number, limit: number, total: number) {
  return { currentPage: page, totalPages: Math.ceil(total / limit), totalItems: total, itemsPerPage: limit };
}
