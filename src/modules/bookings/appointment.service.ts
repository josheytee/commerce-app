import { scheduleJob } from 'src/shared/background-jobs';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Op, QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { OrderItemModel, OrderModel, ServiceBookingModel } from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { orderItemName } from 'src/modules/vendor/orders/order-item-name';
import { BookingStatusEnum } from 'src/shared';
import { daysBetween, lagosInstant, lagosNow, toClock, toMinutes } from './booking-time';
import { BookingFilterQueryDto, BookingListQueryDto } from './booking.dto';
import { pageMeta } from 'src/modules/money/ledger.service';
import { assertRange, assertVendorStore, likePattern } from 'src/shared/listing/listing-query';

/** Hours before a booking that the reminder goes out (0 turns reminders off). */
export const bookingReminderHours = () => envInt('BOOKING_REMINDER_HOURS', 24);

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export type BookingListQuery = BookingListQueryDto;

/**
 * A vendor's appointments: the day's list, checking customers in with
 * their code, completing, and no-shows. Also sends booking reminders.
 */
@Injectable()
export class AppointmentService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AppointmentService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sequelize: Sequelize,
    private readonly orders: OrderService,
    private readonly notify: NotificationService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test' || bookingReminderHours() === 0) return;
    this.timer = scheduleJob('booking-reminders', 10 * 60 * 1000, () => this.sendReminders());
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Where clause for a vendor's bookings. A booking is the vendor's when its
   * store is theirs and its order is theirs; held (unpaid) ones are left out.
   * `range: false` leaves the dates out (for the fixed today/upcoming counts).
   */
  private async bookingFilters(vendorId: number, q: BookingFilterQueryDto, range = true) {
    if (q.date && (q.from || q.to)) throw new BadRequestException('Use date, or from and to, not both');
    const from = q.date ?? q.from;
    const to = q.date ?? q.to;
    assertRange({ from, to });
    await assertVendorStore(vendorId, q.store_id);
    const r: Record<string, unknown> = { vendorId, held: BookingStatusEnum.HELD };
    const where = [`st."vendor_id" = :vendorId`, `o."vendor_id" = :vendorId`, `b."status" <> :held`];
    if (q.store_id) {
      where.push(`b."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    if (q.product_id) {
      where.push(`pv."product_id" = :productId`);
      r.productId = q.product_id;
    }
    const search = q.search?.trim();
    if (search) {
      r.search = likePattern(search);
      where.push(`(o."order_reference" ILIKE :search
        OR o."customer_snapshot" ->> 'name' ILIKE :search
        OR o."customer_snapshot" ->> 'email' ILIKE :search
        OR o."customer_snapshot" ->> 'phone' ILIKE :search
        OR p."name" ILIKE :search
        OR oi."product_variant_snapshot" -> 'product' ->> 'name' ILIKE :search)`);
    }
    if (range) {
      if (!from && !to) {
        where.push(`b."booking_date" >= CAST(:today AS date)`);
        r.today = lagosNow().date;
      }
      if (from) {
        where.push(`b."booking_date" >= CAST(:from AS date)`);
        r.from = from;
      }
      if (to) {
        where.push(`b."booking_date" <= CAST(:to AS date)`);
        r.to = to;
      }
    }
    return { where, r };
  }

  private static readonly FROM = `
    FROM "service_bookings" b
    JOIN "stores" st ON st."id" = b."store_id"
    JOIN "order_items" oi ON oi."service_booking_id" = b."id"
    JOIN "orders" o ON o."id" = oi."order_id"
    LEFT JOIN "product_variants" pv ON pv."id" = b."variant_id"
    LEFT JOIN "products" p ON p."id" = pv."product_id"`;

  /** One page of the vendor's bookings: by default from today on, soonest first. */
  async list(vendorId: number, q: BookingListQuery) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const { where, r } = await this.bookingFilters(vendorId, q);
    if (q.status?.length) {
      where.push(`b."status" IN (:status)`);
      r.status = q.status;
    }
    const sql = where.join(' AND ');
    const dir = q.order === 'desc' ? 'DESC' : 'ASC';
    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT count(DISTINCT b."id")::int AS n ${AppointmentService.FROM} WHERE ${sql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const ids = await this.sequelize.query<{ id: number }>(
      `SELECT b."id", b."booking_date", b."start_time" ${AppointmentService.FROM} WHERE ${sql}
        GROUP BY b."id"
        ORDER BY b."booking_date" ${dir}, b."start_time" ${dir}, b."id" ${dir}
        LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    if (!ids.length) return { items: [], meta: pageMeta(page, limit, n) };

    const bookings = await ServiceBookingModel.findAll({ where: { id: ids.map((i) => i.id) } });
    const items = await OrderItemModel.findAll({
      where: { service_booking_id: ids.map((i) => i.id) },
      include: [{ model: OrderModel, as: 'order', where: { vendor_id: vendorId } }],
    });
    const byBooking = new Map(items.map((i) => [i.service_booking_id, i]));
    const byId = new Map(bookings.map((b) => [b.id, b]));
    const views = ids
      .map((i) => ({ b: byId.get(i.id), item: byBooking.get(i.id) }))
      .filter((x): x is { b: ServiceBookingModel; item: OrderItemModel } => !!x.b && !!x.item)
      .map(({ b, item }) => this.view(b, item));
    return { items: views, meta: pageMeta(page, limit, n) };
  }

  /**
   * Counts for the Bookings page cards. `total`/`by_status` follow the date
   * filter (default today onwards); `today` (not cancelled) and `upcoming`
   * (confirmed, today or later) ignore it.
   */
  async summary(vendorId: number, q: BookingFilterQueryDto) {
    const { where, r } = await this.bookingFilters(vendorId, q);
    const fixed = await this.bookingFilters(vendorId, q, false);
    const statuses = ['confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'];
    const rows = await this.sequelize.query<{ status: string; n: number }>(
      `SELECT b."status", count(DISTINCT b."id")::int AS n ${AppointmentService.FROM}
        WHERE ${where.join(' AND ')} GROUP BY b."status"`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const [fixedRow] = await this.sequelize.query<{ today: number; upcoming: number }>(
      `SELECT count(DISTINCT b."id") FILTER (WHERE b."booking_date" = CAST(:today AS date) AND b."status" <> 'cancelled')::int AS today,
              count(DISTINCT b."id") FILTER (WHERE b."booking_date" >= CAST(:today AS date) AND b."status" = 'confirmed')::int AS upcoming
         ${AppointmentService.FROM} WHERE ${fixed.where.join(' AND ')}`,
      { replacements: { ...fixed.r, today: lagosNow().date }, type: QueryTypes.SELECT },
    );
    const by_status: Record<string, number> = Object.fromEntries(statuses.map((s) => [s, 0]));
    let total = 0;
    for (const row of rows) {
      by_status[row.status] = row.n;
      total += row.n;
    }
    return { total, by_status, today: fixedRow?.today ?? 0, upcoming: fixedRow?.upcoming ?? 0 };
  }

  async get(vendorId: number, bookingId: number) {
    const { booking, item } = await this.resolve(vendorId, bookingId);
    return this.view(booking, item);
  }

  /** The customer is here and gave their code. Only on the day of the booking. */
  async checkIn(vendorId: number, bookingId: number, code: string, userId: number) {
    const { booking, item } = await this.resolve(vendorId, bookingId);
    if (String(booking.booking_date) !== lagosNow().date) {
      throw new BadRequestException(`Check-in is only on the day of the booking (${booking.booking_date})`);
    }
    await this.orders.checkInAppointment(item.order_id, code, userId);
    return this.get(vendorId, bookingId);
  }

  async complete(vendorId: number, bookingId: number, userId: number) {
    const { item } = await this.resolve(vendorId, bookingId);
    await this.orders.finishAppointment(item.order_id, 'completed', 'vendor', userId);
    return this.get(vendorId, bookingId);
  }

  /** Nobody checked in: once the slot is over, the booking is a no-show and the vendor is paid. */
  async noShow(vendorId: number, bookingId: number, userId: number) {
    const { booking, item } = await this.resolve(vendorId, bookingId);
    const ends = lagosInstant(String(booking.booking_date), String(booking.end_time));
    if (Date.now() < ends.getTime()) {
      throw new BadRequestException('A booking can be marked as a no-show once its time is over');
    }
    await this.orders.finishAppointment(item.order_id, 'no_show', 'vendor', userId);
    return this.get(vendorId, bookingId);
  }

  /**
   * Email customers whose confirmed booking starts within
   * BOOKING_REMINDER_HOURS. Bookings made within the last hour are skipped
   * (the confirmation has just gone out).
   */
  async sendReminders(now = new Date()): Promise<number> {
    const hours = bookingReminderHours();
    if (hours === 0) return 0;
    const horizon = new Date(now.getTime() + hours * 3_600_000);
    const today = lagosNow(now).date;
    const lastDay = lagosNow(horizon).date;
    const due = await ServiceBookingModel.findAll({
      where: {
        status: BookingStatusEnum.CONFIRMED,
        reminder_sent: false,
        booking_date: { [Op.between]: [today, lastDay] },
        created_at: { [Op.lt]: new Date(now.getTime() - 3_600_000) },
      },
      limit: 500,
    });
    let sent = 0;
    for (const b of due) {
      const starts = lagosInstant(String(b.booking_date), String(b.start_time));
      if (starts <= now || starts > horizon) continue;
      const item = await OrderItemModel.findOne({
        where: { service_booking_id: b.id },
        include: [{ model: OrderModel, as: 'order' }],
      });
      if (!item?.order) continue;
      await this.sequelize.transaction(async (t) => {
        const [claimed] = await ServiceBookingModel.update(
          { reminder_sent: true },
          { where: { id: b.id, reminder_sent: false, status: BookingStatusEnum.CONFIRMED }, transaction: t },
        );
        if (!claimed) return;
        await this.notify.toCustomer(
          item.order,
          'booking.reminder',
          {
            service: serviceName(item),
            date: String(b.booking_date),
            start_time: toClock(toMinutes(String(b.start_time))),
            end_time: toClock(toMinutes(String(b.end_time))),
          },
          t,
          `:booking:${b.id}`,
        );
        sent++;
      });
    }
    if (sent) this.logger.log(`Sent ${sent} booking reminder(s)`);
    return sent;
  }

  // ---------------------------------------------------------------------

  /** The booking, its order item and order, if the order is this vendor's. */
  private async resolve(vendorId: number, bookingId: number) {
    const booking = await ServiceBookingModel.findByPk(bookingId);
    const item = booking
      ? await OrderItemModel.findOne({
          where: { service_booking_id: booking.id },
          include: [{ model: OrderModel, as: 'order' }],
        })
      : null;
    if (!booking || !item?.order || item.order.vendor_id !== vendorId) {
      throw new NotFoundException('Booking not found');
    }
    return { booking, item };
  }

  private view(b: ServiceBookingModel, item: OrderItemModel) {
    const order = item.order;
    const starts = lagosInstant(String(b.booking_date), String(b.start_time));
    return {
      id: b.id,
      status: b.status,
      service: serviceName(item),
      store_id: b.store_id,
      date: String(b.booking_date),
      start_time: toClock(toMinutes(String(b.start_time))),
      end_time: toClock(toMinutes(String(b.end_time))),
      days_away: daysBetween(lagosNow().date, String(b.booking_date)),
      starts_at: starts.toISOString(),
      checked_in_at: b.checked_in_at,
      cancelled_at: b.cancelled_at,
      cancel_reason: b.cancel_reason,
      note: b.notes || null,
      order: order
        ? {
            id: order.id,
            reference: order.order_reference,
            status: order.status,
            total: order.total_amount,
            customer: { name: order.customer_snapshot?.name ?? null, phone: order.customer_snapshot?.phone ?? null },
          }
        : null,
    };
  }
}

function serviceName(item: OrderItemModel): string {
  return orderItemName(item.product_variant_snapshot, 'Service');
}
