import { scheduleJob } from 'src/shared/background-jobs';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Op, WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { OrderItemModel, OrderModel, ServiceBookingModel, StoreModel } from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { orderItemName } from 'src/modules/vendor/orders/order-item-name';
import { BookingStatusEnum } from 'src/shared';
import { daysBetween, lagosInstant, lagosNow, toClock, toMinutes } from './booking-time';

/** Hours before a booking that the reminder goes out (0 turns reminders off). */
export const bookingReminderHours = () => envInt('BOOKING_REMINDER_HOURS', 24);

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export interface BookingListQuery {
  date?: string;
  status?: BookingStatusEnum;
  store_id?: number;
}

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

  /** Bookings at the vendor's stores: one day, or from today on. Held (unpaid) ones are left out. */
  async list(vendorId: number, q: BookingListQuery) {
    const stores = await StoreModel.findAll({ where: { vendor_id: vendorId }, attributes: ['id'] });
    let storeIds = stores.map((s) => s.id);
    if (q.store_id !== undefined) storeIds = storeIds.filter((id) => id === q.store_id);
    if (!storeIds.length) return [];

    const where: WhereOptions<ServiceBookingModel> = {
      store_id: storeIds,
      status: q.status ?? { [Op.ne]: BookingStatusEnum.HELD },
      booking_date: q.date ?? { [Op.gte]: lagosNow().date },
    };
    const bookings = await ServiceBookingModel.findAll({
      where,
      order: [['booking_date', 'ASC'], ['start_time', 'ASC']],
      limit: 200,
    });
    const items = bookings.length
      ? await OrderItemModel.findAll({
          where: { service_booking_id: bookings.map((b) => b.id) },
          include: [{ model: OrderModel, as: 'order' }],
        })
      : [];
    const byBooking = new Map(items.map((i) => [i.service_booking_id, i]));
    return bookings
      .map((b) => ({ b, item: byBooking.get(b.id) }))
      .filter(({ item }) => item?.order?.vendor_id === vendorId)
      .map(({ b, item }) => this.view(b, item!));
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
