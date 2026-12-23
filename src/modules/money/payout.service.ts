import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Op, QueryTypes, Transaction, UniqueConstraintError, WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  LedgerEntryType,
  OrderModel,
  OPEN_PAYOUT_STATUSES,
  PayoutStatus,
  UserVendorRoleModel,
  VendorModel,
  VendorPayoutModel,
} from 'src/infrastructure';
import { RefundModel } from 'src/infrastructure/database/models/refund.model';
import {
  FlutterwavePaymentProvider,
  FlutterwaveTransfer,
  PaymentProviderError,
} from 'src/infrastructure/payment/providers/flutterwave.provider';
import { LedgerService, pageMeta } from './ledger.service';
import { assertRange, lagosDayEndDate, lagosDayStartDate, pushRange } from 'src/shared/listing/listing-query';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { maskAccountNumber, payoutAccountCooldownHours, PayoutAccountService } from './payout-account.service';

/** Smallest payout a vendor may request, in NGN. */
export function payoutMinimum(): number {
  const raw = process.env.PAYOUT_MINIMUM;
  const n = raw === undefined || raw === '' ? 1000 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 1000;
}

export interface PayoutView {
  id: number;
  vendor_id: number;
  amount: string;
  currency: string;
  status: PayoutStatus;
  reference: string;
  bank_name: string;
  account_number: string; // masked
  account_name: string;
  rejection_reason: string | null;
  failure_reason: string | null;
  reviewed_at: Date | null;
  paid_at: Date | null;
  created_at: Date;
}

/**
 * Vendor payouts: the vendor asks, a platform admin approves, Flutterwave
 * sends the money. Requesting reserves the amount in the ledger at once
 * (a payout debit); a rejected, cancelled or failed payout gives it back
 * (a reversal). Each payout has at most one of each entry.
 */
@Injectable()
export class PayoutService {
  private readonly logger = new Logger(PayoutService.name);

  constructor(
    private readonly sequelize: Sequelize,
    private readonly ledger: LedgerService,
    private readonly accounts: PayoutAccountService,
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly notify: NotificationService,
  ) {}

  async request(vendorId: number, userId: number, amount: number): Promise<PayoutView> {
    const minimum = payoutMinimum();
    if (amount < minimum) {
      throw new BadRequestException(`The smallest payout is NGN ${minimum.toLocaleString('en-NG')}`);
    }
    try {
      return await this.sequelize.transaction(async (t) => {
        // One request at a time per vendor: the balance check and the debit
        // must not interleave with another request.
        await VendorModel.findByPk(vendorId, { attributes: ['id'], transaction: t, lock: t.LOCK.UPDATE });

        const account = await this.accounts.findRaw(vendorId, t);
        if (!account) throw new BadRequestException('Add a payout bank account first');
        const usableFrom = new Date(account.changed_at).getTime() + cooldownMs();
        if (usableFrom > Date.now()) {
          throw new ConflictException(
            `The payout account was changed recently; payouts to it open at ${new Date(usableFrom).toISOString()}`,
          );
        }

        const open = await VendorPayoutModel.findOne({
          where: { vendor_id: vendorId, status: OPEN_PAYOUT_STATUSES },
          transaction: t,
        });
        if (open) throw new ConflictException('A payout is already in progress');

        const { available } = await this.ledger.balance(vendorId, t);
        if (amount > Number(available)) {
          throw new BadRequestException(`Only NGN ${available} is available`);
        }

        const payout = await VendorPayoutModel.create(
          {
            vendor_id: vendorId,
            amount: amount.toFixed(2),
            currency: 'NGN',
            status: PayoutStatus.REQUESTED,
            reference: `OJP-${vendorId}-${randomBytes(6).toString('hex')}`,
            bank_code: account.bank_code,
            bank_name: account.bank_name,
            account_number: account.account_number,
            account_name: account.account_name,
            requested_by: userId,
          } as any,
          { transaction: t },
        );
        await this.ledger.payoutEntry(vendorId, payout.id, LedgerEntryType.PAYOUT, amount, `Payout ${payout.reference}`, t);
        await this.audit(userId, 'payout.request', payout, t);
        return present(payout);
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new ConflictException('A payout is already in progress');
      }
      throw error;
    }
  }

  async cancel(vendorId: number, payoutId: number, userId: number): Promise<PayoutView> {
    return this.sequelize.transaction(async (t) => {
      const payout = await this.lockPayout(payoutId, t, { vendor_id: vendorId });
      if (payout.status !== PayoutStatus.REQUESTED) {
        throw new ConflictException(`A ${payout.status} payout cannot be cancelled`);
      }
      await this.close(payout, PayoutStatus.CANCELLED, {}, 'Payout cancelled', t);
      await this.audit(userId, 'payout.cancel', payout, t);
      return present(payout);
    });
  }

  async listForVendor(vendorId: number, page = 1, limit = 50, f: { status?: string[]; from?: string; to?: string } = {}) {
    assertRange(f);
    const where: WhereOptions<VendorPayoutModel> = { vendor_id: vendorId };
    if (f.status?.length) Object.assign(where, { status: f.status });
    const created: Record<symbol, Date> = {};
    if (f.from) created[Op.gte] = lagosDayStartDate(f.from);
    if (f.to) created[Op.lt] = lagosDayEndDate(f.to);
    if (f.from || f.to) Object.assign(where, { created_at: created });
    return this.list(where, page, limit);
  }

  async list(where: WhereOptions<VendorPayoutModel>, page = 1, limit = 50) {
    const { rows, count } = await VendorPayoutModel.findAndCountAll({
      where,
      order: [['id', 'DESC']],
      offset: (page - 1) * limit,
      limit,
    });
    return { items: rows.map(present), meta: pageMeta(page, limit, count) };
  }

  /** Staff list: each payout with its vendor and why it can't be approved now. */
  async listForAdmin(where: WhereOptions<VendorPayoutModel>, page = 1, limit = 50) {
    const { rows, count } = await VendorPayoutModel.findAndCountAll({
      where,
      include: [{ model: VendorModel, attributes: ['id', 'business_name', 'status'] }],
      order: [['id', 'DESC']],
      offset: (page - 1) * limit,
      limit,
    });
    const items = [];
    for (const p of rows) {
      items.push({ ...present(p), vendor: p.vendor, approval_blockers: await this.approvalBlockers(p) });
    }
    return { items, meta: pageMeta(page, limit, count) };
  }

  /** Staff payout summary: payouts by status and currency (dates on created_at), and ledger balances owed. */
  async summaryForAdmin(q: { vendor_id?: number; from?: string; to?: string }) {
    assertRange(q);
    const r: Record<string, unknown> = {};
    const where = ['true'];
    if (q.vendor_id) {
      where.push('p."vendor_id" = :vendorId');
      r.vendorId = q.vendor_id;
    }
    pushRange(where, r, 'p."created_at"', q, 'requested');
    const rows = await this.sequelize.query<{ status: string; currency: string; count: number; amount: string }>(
      `SELECT p."status", p."currency", count(*)::int AS count, COALESCE(SUM(p."amount"), 0) AS amount
         FROM "vendor_payouts" p WHERE ${where.join(' AND ')}
        GROUP BY 1, 2 ORDER BY 1, 2`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const owed = await this.sequelize.query<{ currency: string; available: string; pending: string }>(
      `SELECT e."currency",
              COALESCE(SUM(e."amount") FILTER (WHERE e."available_at" <= now()), 0) AS available,
              COALESCE(SUM(e."amount") FILTER (WHERE e."available_at" > now()), 0) AS pending
         FROM "vendor_ledger_entries" e
        WHERE (CAST(:vendorId AS integer) IS NULL OR e."vendor_id" = :vendorId)
        GROUP BY 1 ORDER BY 1`,
      { replacements: { vendorId: q.vendor_id ?? null }, type: QueryTypes.SELECT },
    );
    const r2 = (v: string | number) => Math.round(Number(v) * 100) / 100;
    return {
      by_status: rows.map((x) => ({ status: x.status, currency: x.currency, count: x.count, amount: r2(x.amount) })),
      owed: owed.map((x) => ({ currency: x.currency, available: r2(x.available), pending: r2(x.pending) })),
    };
  }

  async getForAdmin(payoutId: number) {
    const payout = await VendorPayoutModel.findByPk(payoutId, {
      include: [{ model: VendorModel, attributes: ['id', 'business_name', 'status'] }],
    });
    if (!payout) throw new NotFoundException('Payout not found');
    const balance = await this.ledger.balance(payout.vendor_id);
    return {
      ...present(payout),
      // Admins approve against the real account; full number shown here only.
      account_number_full: payout.account_number,
      transfer_id: payout.transfer_id,
      vendor: payout.vendor,
      vendor_balance: balance,
      approval_blockers: await this.approvalBlockers(payout),
    };
  }

  /**
   * Why a payout can't be approved now; empty means it can. The amount was
   * taken from the vendor's balance when requested, so a balance below zero
   * means refunds or corrections since then have used part of it. A refund
   * still pending or being sent may yet take back more of the vendor's share.
   */
  async approvalBlockers(payout: VendorPayoutModel, t?: Transaction): Promise<string[]> {
    if (payout.status !== PayoutStatus.REQUESTED) {
      return [`This payout is ${payout.status}; only a requested payout can be approved`];
    }
    const blockers: string[] = [];
    const { available } = await this.ledger.balance(payout.vendor_id, t);
    if (Number(available) < 0) {
      blockers.push(
        `Insufficient available balance: the vendor's balance after this payout is NGN ${available} (refunds or adjustments since it was requested)`,
      );
    }
    const inFlight = await RefundModel.count({
      where: { status: { [Op.in]: ['pending', 'processing'] } },
      include: [{ model: OrderModel, attributes: [], where: { vendor_id: payout.vendor_id }, required: true }],
      transaction: t,
    });
    if (inFlight > 0) {
      blockers.push(
        `The vendor has ${inFlight} refund${inFlight === 1 ? '' : 's'} pending or processing: send or resolve ${inFlight === 1 ? 'it' : 'them'} first`,
      );
    }
    return blockers;
  }

  async reject(payoutId: number, adminId: number, reason: string): Promise<PayoutView> {
    return this.sequelize.transaction(async (t) => {
      const payout = await this.lockPayout(payoutId, t);
      if (payout.status !== PayoutStatus.REQUESTED) {
        throw new ConflictException(`A ${payout.status} payout cannot be rejected`);
      }
      await this.close(
        payout,
        PayoutStatus.REJECTED,
        { reviewed_by: adminId, reviewed_at: new Date(), rejection_reason: reason },
        `Payout rejected: ${reason}`,
        t,
      );
      await this.audit(adminId, 'payout.reject', payout, t, { reason });
      await this.notifyVendor(payout, 'payout.rejected', t, { reason });
      return present(payout);
    });
  }

  /**
   * Approve and send. The payout is marked processing (and committed)
   * before Flutterwave is called, so a crash or a second click cannot send
   * it twice; the unique reference also stops Flutterwave paying it twice.
   */
  async approve(payoutId: number, adminId: number): Promise<PayoutView> {
    const payout = await this.sequelize.transaction(async (t) => {
      const p = await this.lockPayout(payoutId, t);
      if (p.status !== PayoutStatus.REQUESTED) {
        throw new ConflictException(`A ${p.status} payout cannot be approved`);
      }
      await this.assertNotOwnVendor(adminId, p.vendor_id, t);
      // Lock the vendor: refunds for its orders are created under the same
      // lock, so one being created now is either seen below or waits.
      // Lock order everywhere: (refund ->) order -> vendor, payout -> vendor;
      // nothing takes another row lock after the vendor's, so no cycle.
      await VendorModel.findByPk(p.vendor_id, { attributes: ['id'], paranoid: false, transaction: t, lock: t.LOCK.NO_KEY_UPDATE });
      const blockers = await this.approvalBlockers(p, t);
      if (blockers.length) throw new ConflictException(blockers.join('. '));
      await p.update(
        { status: PayoutStatus.PROCESSING, reviewed_by: adminId, reviewed_at: new Date() },
        { transaction: t },
      );
      await this.audit(adminId, 'payout.approve', p, t);
      return p;
    });

    let transfer: FlutterwaveTransfer;
    try {
      transfer = await this.flutterwave.createTransfer({
        reference: payout.reference,
        amount: Number(payout.amount),
        currency: payout.currency,
        bankCode: payout.bank_code,
        accountNumber: payout.account_number,
        narration: `Ojalanta payout ${payout.reference}`,
      });
    } catch (error) {
      const refused =
        error instanceof PaymentProviderError &&
        error.httpStatus !== undefined &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500;
      if (refused) {
        // Flutterwave refused it outright: nothing was sent.
        return this.settle(payout.id, { status: 'FAILED', complete_message: 'Transfer refused by the payment provider' });
      }
      // Unknown outcome (timeout, 5xx): leave it processing. The
      // transfer.completed webhook, matched by reference, settles it.
      this.logger.error(`Payout ${payout.reference}: transfer outcome unknown`, error as Error);
      await payout.update({ failure_reason: 'Transfer outcome unknown; awaiting the payment provider' });
      return present(payout);
    }

    await payout.update({ transfer_id: String(transfer.id) });
    if (transfer.status === 'SUCCESSFUL' || transfer.status === 'FAILED') {
      return this.settle(payout.id, transfer);
    }
    return present(payout);
  }

  /**
   * Flutterwave's transfer.completed webhook. The body only tells us which
   * transfer; its outcome is fetched from Flutterwave.
   */
  async handleTransferWebhook(transferId: string | number): Promise<void> {
    const transfer = await this.flutterwave.getTransfer(transferId);
    const payout = await VendorPayoutModel.findOne({ where: { reference: transfer.reference } });
    if (!payout) {
      this.logger.warn(`Transfer ${transfer.id} (${transfer.reference}) matches no payout`);
      return;
    }
    if (!payout.transfer_id) await payout.update({ transfer_id: String(transfer.id) });
    await this.settle(payout.id, transfer);
  }

  /** Admin: ask Flutterwave again about a processing payout. */
  async refresh(payoutId: number): Promise<PayoutView> {
    const payout = await VendorPayoutModel.findByPk(payoutId);
    if (!payout) throw new NotFoundException('Payout not found');
    if (payout.status !== PayoutStatus.PROCESSING) return present(payout);
    if (!payout.transfer_id) {
      throw new ConflictException(
        'Flutterwave has not confirmed this transfer yet; it will settle when its webhook arrives. Check the Flutterwave dashboard for the reference ' +
          payout.reference,
      );
    }
    const transfer = await this.flutterwave.getTransfer(payout.transfer_id);
    return this.settle(payout.id, transfer);
  }

  /** Apply a transfer's final status once; anything else is left alone. */
  private async settle(
    payoutId: number,
    transfer: Pick<FlutterwaveTransfer, 'status' | 'complete_message'> & Partial<FlutterwaveTransfer>,
  ): Promise<PayoutView> {
    return this.sequelize.transaction(async (t) => {
      const payout = await this.lockPayout(payoutId, t);
      if (payout.status !== PayoutStatus.PROCESSING) return present(payout);

      if (transfer.amount !== undefined && Math.abs(transfer.amount - Number(payout.amount)) > 0.005) {
        this.logger.error(`Payout ${payout.reference}: transfer amount ${transfer.amount} != ${payout.amount}`);
      }

      if (transfer.status === 'SUCCESSFUL') {
        await payout.update({ status: PayoutStatus.PAID, paid_at: new Date(), failure_reason: null }, { transaction: t });
        // Settled by Flutterwave; recorded against the approving admin.
        await this.audit(payout.reviewed_by, 'payout.paid', payout, t, { by: 'payment_provider' });
        await this.notifyVendor(payout, 'payout.paid', t);
      } else if (transfer.status === 'FAILED') {
        const reason = (transfer.complete_message || 'Transfer failed').slice(0, 500);
        await this.close(payout, PayoutStatus.FAILED, { failure_reason: reason }, `Payout failed: ${reason}`, t);
        await this.audit(payout.reviewed_by, 'payout.failed', payout, t, { reason, by: 'payment_provider' });
        await this.notifyVendor(payout, 'payout.failed', t, { reason });
      }
      return present(payout);
    });
  }

  /** End a payout that sent nothing, and give the money back. */
  private async close(
    payout: VendorPayoutModel,
    status: PayoutStatus.CANCELLED | PayoutStatus.REJECTED | PayoutStatus.FAILED,
    values: Partial<VendorPayoutModel>,
    description: string,
    t: Transaction,
  ) {
    await payout.update({ ...values, status }, { transaction: t });
    await this.ledger.payoutEntry(
      payout.vendor_id,
      payout.id,
      LedgerEntryType.PAYOUT_REVERSAL,
      Number(payout.amount),
      description.slice(0, 500),
      t,
    );
  }

  private notifyVendor(payout: VendorPayoutModel, template: string, t: Transaction, extra: Record<string, unknown> = {}) {
    return this.notify.toVendor(
      payout.vendor_id,
      template,
      {
        amount: payout.amount,
        reference: payout.reference,
        bank_name: payout.bank_name,
        account_name: payout.account_name,
        account_number: maskAccountNumber(payout.account_number),
        ...extra,
      },
      `${template}:payout:${payout.id}`,
      t,
    );
  }

  private async lockPayout(id: number, t: Transaction, where: Record<string, unknown> = {}) {
    const payout = await VendorPayoutModel.findOne({
      where: { id, ...where },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!payout) throw new NotFoundException('Payout not found');
    return payout;
  }

  /** An admin who owns or works for the vendor may not approve its payout. */
  private async assertNotOwnVendor(adminId: number, vendorId: number, t: Transaction) {
    const vendor = await VendorModel.findByPk(vendorId, { attributes: ['id', 'user_id'], paranoid: false, transaction: t });
    const member = await UserVendorRoleModel.count({ where: { user_id: adminId, vendor_id: vendorId }, transaction: t });
    if (vendor?.user_id === adminId || member > 0) {
      throw new ForbiddenException("You cannot approve a payout for a vendor you belong to");
    }
  }

  private audit(
    userId: number,
    action: string,
    payout: VendorPayoutModel,
    t: Transaction,
    extra: Record<string, unknown> = {},
  ) {
    return AuditLogModel.create(
      {
        user_id: userId,
        action,
        entity: 'vendor_payout',
        entity_id: payout.id,
        new_values: {
          vendor_id: payout.vendor_id,
          amount: payout.amount,
          status: payout.status,
          reference: payout.reference,
          account_number: maskAccountNumber(payout.account_number),
          ...extra,
        },
      } as any,
      { transaction: t },
    );
  }
}

function cooldownMs(): number {
  return payoutAccountCooldownHours() * 3600_000;
}

export function present(p: VendorPayoutModel): PayoutView {
  return {
    id: p.id,
    vendor_id: p.vendor_id,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    reference: p.reference,
    bank_name: p.bank_name,
    account_number: maskAccountNumber(p.account_number),
    account_name: p.account_name,
    rejection_reason: p.rejection_reason,
    failure_reason: p.failure_reason,
    reviewed_at: p.reviewed_at,
    paid_at: p.paid_at,
    created_at: (p as any).created_at ?? (p as any).createdAt,
  };
}
