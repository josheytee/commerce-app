import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { assertRange, likePattern, pushRange } from 'src/shared/listing/listing-query';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, CheckoutSessionModel, OrderModel, VendorModel } from 'src/infrastructure';
import { RefundModel } from 'src/infrastructure/database/models/refund.model';
import {
  FlutterwavePaymentProvider,
  FlutterwaveRefund,
  PaymentProviderError,
} from 'src/infrastructure/payment/providers/flutterwave.provider';
import { OrderStatusEnum } from 'src/shared';
import { pageMeta } from 'src/modules/money/ledger.service';
import { lockVendorForRefund, OrderService } from '../order.service';
import { NotificationService } from 'src/modules/notifications/notification.service';

export type RefundStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
export const REFUND_STATUSES: RefundStatus[] = ['pending', 'processing', 'completed', 'failed', 'cancelled'];
export interface RefundListFilter {
  vendor_id?: number;
  search?: string;
  from?: string;
  to?: string;
}
const IN_FLIGHT: RefundStatus[] = ['pending', 'processing'];

/** Paid and still with the store: a full refund here should be a cancellation. */
const UNSHIPPED = [OrderStatusEnum.CONFIRMED, OrderStatusEnum.PROCESSING, OrderStatusEnum.READY_FOR_PICKUP];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The order (and its checkout's payment) staff see with each refund (contract C3). */
const ORDER_VIEW = {
  model: OrderModel,
  attributes: ['id', 'order_reference', 'vendor_id', 'status', 'total_amount', 'amount_paid', 'amount_refunded', 'checkout_session_id'],
  include: [{ model: CheckoutSessionModel, attributes: ['id', 'payment_reference', 'payment_provider'] }],
};

/**
 * Refunds go back to the card or account that paid, through Flutterwave.
 * A refund is pending until an admin sends it (cancelled orders create
 * pending refunds), processing while Flutterwave handles it, then
 * completed or failed. Only completed refunds change the order's
 * amount_refunded and the vendor's ledger. A failed refund can be sent again.
 * Staff can cancel (void) a pending or failed one, which moved no money.
 */
@Injectable()
export class RefundService {
  private readonly logger = new Logger(RefundService.name);

  constructor(
    private readonly sequelize: Sequelize,
    private readonly orders: OrderService,
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly notify: NotificationService,
  ) {}

  /** Admin: refund part or all of a paid order, and send it. */
  async create(orderId: number, amount: number, reason: string, adminId: number) {
    const refund = await this.sequelize.transaction(async (t) => {
      const order = await OrderModel.findByPk(orderId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order) throw new NotFoundException('Order not found');
      const paid = Number(order.amount_paid ?? 0);
      if (!(paid > 0)) throw new BadRequestException('This order has not been paid');

      const inFlight = Number(
        (await RefundModel.sum('amount', {
          where: { order_id: orderId, status: { [Op.in]: IN_FLIGHT } },
          transaction: t,
        })) ?? 0,
      );
      const refundable = round2(paid - Number(order.amount_refunded ?? 0) - inFlight);
      if (amount > refundable + 0.005) {
        throw new BadRequestException(
          `At most ${refundable.toFixed(2)} can be refunded` + (inFlight > 0 ? ` (${inFlight.toFixed(2)} is already being refunded)` : ''),
        );
      }
      if (UNSHIPPED.includes(order.status as OrderStatusEnum) && amount >= refundable - 0.005) {
        throw new BadRequestException(
          'This order has not shipped: cancel it instead, which releases the stock and creates the refund',
        );
      }

      await lockVendorForRefund(order.vendor_id, t);
      const r = await RefundModel.create(
        {
          order_id: orderId,
          amount: amount.toFixed(2),
          reason: 'admin_refund',
          notes: reason,
          status: 'pending',
          metadata: { requested_by: adminId },
        } as any,
        { transaction: t },
      );
      await this.audit(adminId, 'refund.create', r, t, { reason });
      return r;
    });
    return this.process(refund.id, adminId);
  }

  /**
   * Send a pending (or failed) refund to Flutterwave. It is marked
   * processing and committed first, so it is never sent twice.
   */
  async process(refundId: number, adminId: number) {
    const { refund, transactionId } = await this.sequelize.transaction(async (t) => {
      const r = await this.lock(refundId, t);
      if (r.status !== 'pending' && r.status !== 'failed') {
        throw new ConflictException(`A ${r.status} refund cannot be sent`);
      }
      const order = await OrderModel.findByPk(r.order_id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order) throw new NotFoundException('Order not found');
      // It must still fit in what is left to refund: paid, less refunds
      // completed and the order's other refunds in flight. The order row is
      // locked, so two sends cannot both pass this check.
      // - A pending refund counts only others already sent (processing):
      //   among pending ones (e.g. old duplicates) the first sent wins.
      // - A failed retry also counts other pending refunds: one created
      //   after it failed (e.g. the cancellation refund) already covers what
      //   is left, and must not be the one stranded.
      const others = Number(
        (await RefundModel.sum('amount', {
          where: {
            order_id: order.id,
            id: { [Op.ne]: r.id },
            status: r.status === 'failed' ? { [Op.in]: IN_FLIGHT } : 'processing',
          },
          transaction: t,
        })) ?? 0,
      );
      const left = round2(Number(order.amount_paid ?? 0) - Number(order.amount_refunded ?? 0) - others);
      if (Number(r.amount) > left + 0.005) {
        throw new ConflictException(
          `Only ${Math.max(0, left).toFixed(2)} is left to refund on this order` +
            (others > 0 ? ` (${others.toFixed(2)} is already being refunded)` : ''),
        );
      }
      const session = await CheckoutSessionModel.findByPk(order.checkout_session_id, {
        attributes: ['id', 'payment_reference', 'payment_provider'],
        transaction: t,
      });
      const ref = session?.payment_reference;
      if (!ref || session?.payment_provider !== 'flutterwave') {
        throw new ConflictException('This order has no Flutterwave payment to refund against');
      }
      await r.update(
        {
          status: 'processing',
          metadata: { ...(r.metadata ?? {}), sent_by: adminId, sent_at: new Date().toISOString(), failure: undefined },
        },
        { transaction: t },
      );
      await this.audit(adminId, 'refund.send', r, t);
      return { refund: r, transactionId: String(ref) };
    });

    let result: FlutterwaveRefund;
    try {
      result = await this.flutterwave.refundTransaction(transactionId, Number(refund.amount));
    } catch (error) {
      const refused =
        error instanceof PaymentProviderError &&
        error.httpStatus !== undefined &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500;
      if (refused) {
        return this.fail(refund.id, 'Refund refused by the payment provider', adminId);
      }
      this.logger.error(`Refund ${refund.id}: outcome unknown`, error as Error);
      await refund.update({
        metadata: { ...(refund.metadata ?? {}), note: 'Outcome unknown; check Flutterwave, then resolve this refund' },
      });
      return present(refund);
    }

    await refund.update({ transaction_id: String(result.id) });
    return this.apply(refund.id, result, adminId);
  }

  /** Admin: ask Flutterwave again about a processing refund. */
  async refresh(refundId: number, adminId: number) {
    const refund = await RefundModel.findByPk(refundId);
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== 'processing') return present(refund);
    if (!refund.transaction_id) {
      throw new ConflictException(
        'Flutterwave never confirmed this refund. Check the Flutterwave dashboard, then resolve it as completed or failed.',
      );
    }
    return this.apply(refund.id, await this.flutterwave.getRefund(refund.transaction_id), adminId);
  }

  /**
   * Admin: settle a processing refund by hand, after checking Flutterwave's
   * dashboard (for when the provider's answer was lost).
   */
  async resolve(refundId: number, outcome: 'completed' | 'failed', note: string, adminId: number) {
    if (outcome === 'failed') return this.fail(refundId, note, adminId, true);
    return this.complete(refundId, adminId, note, true);
  }

  /**
   * Admin: void a refund that never moved money (pending, or failed at the
   * provider), e.g. a duplicate or one the customer and staff replaced with
   * another amount. It no longer counts as in flight. Audited; a note is
   * required. Processing and completed refunds can't be voided.
   */
  async cancel(refundId: number, note: string, adminId: number) {
    return this.sequelize.transaction(async (t) => {
      const refund = await this.lock(refundId, t);
      if (refund.status !== 'pending' && refund.status !== 'failed') {
        throw new ConflictException(`A ${refund.status} refund cannot be cancelled`);
      }
      const from = refund.status;
      await refund.update(
        {
          status: 'cancelled',
          metadata: {
            ...(refund.metadata ?? {}),
            cancelled_by: adminId,
            cancelled_at: new Date().toISOString(),
            cancel_note: note.slice(0, 500),
            cancelled_from: from,
          },
        },
        { transaction: t },
      );
      await this.audit(adminId, 'refund.cancel', refund, t, { note, from });
      return present(refund);
    });
  }

  /** Raw-SQL where for refunds (rf) joined to their order (o). */
  private listFilters(q: RefundListFilter) {
    assertRange(q);
    const r: Record<string, unknown> = {};
    const where = ['true'];
    if (q.vendor_id) {
      where.push('o."vendor_id" = :vendorId');
      r.vendorId = q.vendor_id;
    }
    const search = q.search?.trim();
    if (search) {
      where.push('o."order_reference" ILIKE :search');
      r.search = likePattern(search);
    }
    pushRange(where, r, 'rf."created_at"', q, 'created');
    return { where, r };
  }

  /** Staff list, newest first: filter by status, business, order reference and the Lagos day asked for. */
  async list(q: RefundListFilter & { status?: RefundStatus[]; page?: number; limit?: number } = {}) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const { where, r } = this.listFilters(q);
    if (q.status?.length) {
      where.push('rf."status" IN (:status)');
      r.status = q.status;
    }
    const sql = where.join(' AND ');
    const from = `FROM "refunds" rf JOIN "orders" o ON o."id" = rf."order_id"`;
    const [{ n }] = await this.sequelize.query<{ n: number }>(`SELECT count(*)::int AS n ${from} WHERE ${sql}`, {
      replacements: r,
      type: QueryTypes.SELECT,
    });
    const ids = await this.sequelize.query<{ id: number }>(
      `SELECT rf."id" ${from} WHERE ${sql} ORDER BY rf."id" DESC LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    const rows = ids.length ? await RefundModel.findAll({ where: { id: ids.map((i) => i.id) }, include: [ORDER_VIEW] }) : [];
    const vendorIds = [...new Set(rows.map((x) => (x as any).order?.vendor_id).filter(Boolean))] as number[];
    const vendors = vendorIds.length
      ? await VendorModel.findAll({ where: { id: vendorIds }, attributes: ['id', 'business_name'], paranoid: false })
      : [];
    const vendorById = new Map(vendors.map((v) => [v.id, { id: v.id, business_name: v.business_name }]));
    const byId = new Map(rows.map((x) => [x.id, x]));
    const items = ids
      .map((i) => byId.get(i.id))
      .filter((x): x is RefundModel => !!x)
      .map((x) => ({ ...present(x), vendor: vendorById.get((x as any).order?.vendor_id) ?? null }));
    return { items, meta: pageMeta(page, limit, n) };
  }

  /** Refund counts and amounts by status and currency (the order's), for the staff Refunds page. */
  async summary(q: RefundListFilter = {}) {
    const { where, r } = this.listFilters(q);
    const rows = await this.sequelize.query<{ status: string; currency: string; count: number; amount: string }>(
      `SELECT rf."status", COALESCE(o."currency", 'NGN') AS currency, count(*)::int AS count, COALESCE(SUM(rf."amount"), 0) AS amount
         FROM "refunds" rf JOIN "orders" o ON o."id" = rf."order_id"
        WHERE ${where.join(' AND ')}
        GROUP BY 1, 2 ORDER BY 1, 2`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    return {
      by_status: rows.map((x) => ({ status: x.status, currency: x.currency, count: x.count, amount: Math.round(Number(x.amount) * 100) / 100 })),
    };
  }

  async forOrder(orderId: number) {
    const rows = await RefundModel.findAll({
      where: { order_id: orderId },
      include: [ORDER_VIEW],
      order: [['id', 'ASC']],
    });
    return rows.map(present);
  }

  private async apply(refundId: number, result: FlutterwaveRefund, adminId: number) {
    if (result.status === 'completed' || result.status === 'successful') {
      return this.complete(refundId, adminId);
    }
    if (result.status === 'failed') return this.fail(refundId, 'Refund failed at the payment provider', adminId);
    // Still pending at Flutterwave: refresh later.
    const refund = await RefundModel.findByPk(refundId);
    return present(refund!);
  }

  private async complete(refundId: number, adminId: number, note = '', manual = false) {
    return this.sequelize.transaction(async (t) => {
      const refund = await this.lock(refundId, t);
      if (refund.status === 'completed') return present(refund);
      if (refund.status !== 'processing') {
        throw new ConflictException(`A ${refund.status} refund cannot be completed`);
      }
      await refund.update(
        { status: 'completed', metadata: { ...(refund.metadata ?? {}), completed_at: new Date().toISOString(), ...(manual ? { resolved_by: adminId, resolution_note: note } : {}) } },
        { transaction: t },
      );
      const order = await this.orders.recordRefund(refund.order_id, refund.id, Number(refund.amount), refund.notes ?? '', adminId, t);
      await this.notify.toCustomer(order, 'refund.completed', { amount: refund.amount }, t, `:refund:${refund.id}`);
      await this.audit(adminId, manual ? 'refund.resolve_completed' : 'refund.completed', refund, t, manual ? { note } : {});
      return present(refund);
    });
  }

  private async fail(refundId: number, reason: string, adminId: number, manual = false) {
    return this.sequelize.transaction(async (t) => {
      const refund = await this.lock(refundId, t);
      if (refund.status !== 'processing') {
        if (refund.status === 'failed') return present(refund);
        throw new ConflictException(`A ${refund.status} refund cannot be marked failed`);
      }
      await refund.update(
        { status: 'failed', metadata: { ...(refund.metadata ?? {}), failure: reason.slice(0, 500), ...(manual ? { resolved_by: adminId } : {}) } },
        { transaction: t },
      );
      await this.audit(adminId, manual ? 'refund.resolve_failed' : 'refund.failed', refund, t, { reason });
      return present(refund);
    });
  }

  private async lock(id: number, t: Transaction) {
    const refund = await RefundModel.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!refund) throw new NotFoundException('Refund not found');
    return refund;
  }

  private audit(userId: number, action: string, r: RefundModel, t: Transaction, extra: Record<string, unknown> = {}) {
    return AuditLogModel.create(
      {
        user_id: userId,
        action,
        entity: 'refund',
        entity_id: r.id,
        new_values: { order_id: r.order_id, amount: r.amount, status: r.status, ...extra },
      } as any,
      { transaction: t },
    );
  }
}

export function present(r: RefundModel) {
  const m = r.metadata ?? {};
  const order = (r as any).order as OrderModel | undefined;
  return {
    id: r.id,
    order_id: r.order_id,
    amount: r.amount,
    status: r.status as RefundStatus,
    reason: r.reason,
    notes: r.notes,
    provider_refund_id: r.transaction_id ?? null,
    failure: m.failure ?? null,
    note: m.note ?? null,
    cancel_note: m.cancel_note ?? null,
    order: order
      ? {
          id: order.id,
          order_reference: order.order_reference,
          vendor_id: order.vendor_id,
          status: order.status,
          total_amount: order.total_amount,
          amount_paid: order.amount_paid,
          amount_refunded: order.amount_refunded,
        }
      : undefined,
    // The Flutterwave transaction the refund goes back against
    payment_reference: order?.checkout_session?.payment_reference ?? null,
    created_at: r.created_at ?? (r as any).createdAt,
    updated_at: r.updated_at ?? (r as any).updatedAt,
  };
}
