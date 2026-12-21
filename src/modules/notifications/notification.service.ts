import { scheduleJob } from 'src/shared/background-jobs';
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { orderItemName } from 'src/modules/vendor/orders/order-item-name';
import { QueryTypes, Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  CustomerModel,
  NotificationModel,
  NotificationStatus,
  OrderItemModel,
  OrderModel,
  UserModel,
  VendorModel,
} from 'src/infrastructure';
import { MailTransport, maskEmail } from './mail-transport';
import { render } from './templates';

const MAX_ATTEMPTS = 6;
const BATCH = 25;
/** A row left "sending" this long (a crash mid-send) is tried again. */
const STUCK_MS = 10 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 15_000;

export interface EnqueueInput {
  to: string | null | undefined;
  template: string;
  data: Record<string, any>;
  /** The same key twice queues one email. */
  dedupeKey?: string;
}

/**
 * Transactional email through an outbox. enqueue() writes a row inside the
 * caller's transaction; sweep() sends due rows (every
 * NOTIFICATION_SWEEP_INTERVAL_MS, and right after a commit that queued
 * mail), retrying with backoff up to MAX_ATTEMPTS. Sending is at least once.
 */
@Injectable()
export class NotificationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private enabled = false;

  constructor(
    private readonly sequelize: Sequelize,
    private readonly transport: MailTransport,
  ) {}

  onApplicationBootstrap(): void {
    const raw = process.env.NOTIFICATION_SWEEP_INTERVAL_MS;
    const interval = raw === undefined || raw === '' ? DEFAULT_INTERVAL_MS : Number(raw);
    if (process.env.NODE_ENV === 'test' || !Number.isFinite(interval) || interval <= 0) return;
    this.enabled = true;
    this.timer = scheduleJob('email-outbox', interval, () => this.sweep());
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async enqueue(input: EnqueueInput, t?: Transaction): Promise<void> {
    const to = input.to?.trim();
    if (!to || !to.includes('@')) return;
    // ON CONFLICT DO NOTHING: a duplicate must not abort the caller's transaction.
    await NotificationModel.bulkCreate(
      [
        {
          channel: 'email',
          recipient: to,
          template: input.template,
          data: input.data,
          status: NotificationStatus.PENDING,
          next_attempt_at: new Date(),
          dedupe_key: input.dedupeKey ?? null,
        } as any,
      ],
      { transaction: t, ignoreDuplicates: true },
    );
    if (this.enabled) {
      const kick = (): void => {
        setImmediate(() => void this.sweep());
      };
      if (t) t.afterCommit(kick);
      else kick();
    }
  }

  /** Send what is due. Safe to run on several instances at once. */
  async sweep(): Promise<{ sent: number; failed: number }> {
    const result = { sent: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      await this.sequelize.query(
        `UPDATE notifications SET status = 'pending', updated_at = NOW()
          WHERE status = 'sending' AND updated_at < :stuck`,
        { replacements: { stuck: new Date(Date.now() - STUCK_MS) } },
      );
      const rows = (await this.sequelize.query(
        `UPDATE notifications SET status = 'sending', attempts = attempts + 1, updated_at = NOW()
          WHERE id IN (
            SELECT id FROM notifications
             WHERE status = 'pending' AND next_attempt_at <= NOW()
             ORDER BY id LIMIT ${BATCH}
             FOR UPDATE SKIP LOCKED)
          RETURNING id, recipient, template, data, attempts`,
        { type: QueryTypes.SELECT },
      )) as Array<{ id: number; recipient: string; template: string; data: any; attempts: number }>;

      // RETURNING does not keep the subquery's order: send oldest first.
      rows.sort((a, b) => a.id - b.id);
      for (const row of rows) {
        try {
          const message = render(row.template, row.data ?? {});
          await this.transport.send({ to: row.recipient, ...message });
          await NotificationModel.update(
            { status: NotificationStatus.SENT, sent_at: new Date(), last_error: null, data: scrub(row.data) },
            { where: { id: row.id } },
          );
          result.sent++;
        } catch (error) {
          const final = row.attempts >= MAX_ATTEMPTS;
          const message = (error as Error)?.message ?? String(error);
          await NotificationModel.update(
            {
              status: final ? NotificationStatus.FAILED : NotificationStatus.PENDING,
              last_error: message.slice(0, 500),
              // 1, 4, 16, 64, 256 minutes
              next_attempt_at: new Date(Date.now() + Math.pow(4, row.attempts - 1) * 60_000),
            },
            { where: { id: row.id } },
          );
          result.failed++;
          this.logger.warn(
            `Email ${row.template} to ${maskEmail(row.recipient)} failed (attempt ${row.attempts}${final ? ', giving up' : ''}): ${message}`,
          );
        }
      }
    } finally {
      this.running = false;
    }
    return result;
  }

  // ---------------------------------------------------------------------
  // Who gets what
  // ---------------------------------------------------------------------

  /** Email the order's customer (address from the order's snapshot). */
  async toCustomer(
    order: OrderModel,
    template: string,
    extra: Record<string, any>,
    t?: Transaction,
    dedupeSuffix = '',
  ): Promise<void> {
    const customer = order.customer_snapshot;
    let to = customer?.email;
    if (!to || to === 'unknown@example.com') {
      // Orders from before the snapshot carried the account email.
      const row = await CustomerModel.findByPk(order.customer_id, {
        attributes: ['id'],
        include: [{ model: UserModel, attributes: ['email'] }],
        transaction: t,
      });
      to = row?.user?.email;
    }
    await this.enqueue(
      {
        to,
        template,
        data: {
          name: customer?.name?.split(' ')[0],
          order_reference: order.order_reference,
          store_name: order.store_snapshot?.name ?? order.store_snapshot?.vendor_name,
          currency: order.currency ?? 'NGN',
          ...extra,
        },
        dedupeKey: `${template}:order:${order.id}${dedupeSuffix}`,
      },
      t,
    );
  }

  /** Email a vendor (its business email, else its owner's). */
  async toVendor(
    vendorId: number,
    template: string,
    extra: Record<string, any>,
    dedupeKey: string | undefined,
    t?: Transaction,
  ): Promise<void> {
    const vendor = await VendorModel.findByPk(vendorId, {
      attributes: ['id', 'business_name', 'business_email', 'user_id'],
      paranoid: false,
      transaction: t,
    });
    if (!vendor) return;
    let to = vendor.business_email;
    if (!to) {
      const owner = await UserModel.findByPk(vendor.user_id, { attributes: ['email'], transaction: t });
      to = owner?.email;
    }
    await this.enqueue({ to, template, data: { vendor_name: vendor.business_name, ...extra }, dedupeKey }, t);
  }

  async toUser(userId: number, template: string, extra: Record<string, any>, t?: Transaction, dedupeKey?: string) {
    const user = await UserModel.findByPk(userId, { attributes: ['email', 'first_name', 'username'], transaction: t });
    if (!user) return;
    await this.enqueue(
      { to: user.email, template, data: { name: user.first_name || user.username, ...extra }, dedupeKey },
      t,
    );
  }

  /** Paid order: the customer's confirmation and the vendor's new-order email. */
  async orderPaid(order: OrderModel, t: Transaction): Promise<void> {
    const items =
      order.items ??
      (await OrderItemModel.findAll({ where: { order_id: order.id }, transaction: t }));
    const lines = items.map((i) => ({
      name: orderItemName(i.product_variant_snapshot),
      quantity: i.quantity,
      total: i.total_price,
    }));
    const app = process.env.APP_URL;
    // Downloads are on the order page; a digital-only order has nothing else to wait for
    const downloads = items.some((i) => i.fulfillment_type === 'digital');
    await this.toCustomer(order, 'order.confirmed', {
      items: lines,
      total: order.total_amount,
      downloads,
      digital_only: order.fulfillment_mode === 'digital',
      url: app ? (downloads ? `${app}/customer/orders/${order.id}` : `${app}/customer`) : undefined,
    }, t);
    const vendorApp = process.env.VENDOR_APP_URL;
    await this.toVendor(
      order.vendor_id,
      'vendor.new_order',
      {
        order_reference: order.order_reference,
        fulfillment_mode: order.fulfillment_mode,
        items: lines,
        total: order.total_amount,
        currency: order.currency ?? 'NGN',
        url: vendorApp ? `${vendorApp}/orders/${order.id}` : undefined,
      },
      `vendor.new_order:order:${order.id}`,
      t,
    );
  }
}

/**
 * Data keys listed in `__secret` (codes, reset links) are dropped once the
 * email is sent, so they don't stay readable in the database.
 */
export function scrub(data: Record<string, any> | null): Record<string, any> {
  if (!data || !Array.isArray(data.__secret)) return data ?? {};
  const out = { ...data };
  for (const key of data.__secret) {
    if (typeof key === 'string' && key in out) out[key] = '[sent]';
  }
  return out;
}
