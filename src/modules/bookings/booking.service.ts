import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Op, Transaction, WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  ProductModel,
  ProductVariantModel,
  ServiceBookingModel,
  StoreClosureModel,
  StoreHoursModel,
  StoreModel,
} from 'src/infrastructure';
import { BookingStatusEnum, ProductStatusEnum, ProductTypeEnum } from 'src/shared';
import { daysBetween, isValidDate, lagosNow, toClock, toMinutes, weekdayOf } from './booking-time';

/** Minutes a slot stays held while it sits in a cart. */
export const bookingHoldMinutes = () => envInt('BOOKING_HOLD_MINUTES', 15);
/** How soon a slot may start, in minutes from now. */
const minNoticeMinutes = () => envInt('BOOKING_MIN_NOTICE_MINUTES', 60);
/** How far ahead customers can book, in days. */
const maxDaysAhead = () => envInt('BOOKING_MAX_DAYS_AHEAD', 60);

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export interface HoursRange {
  weekday: number;
  opens_at: string;
  closes_at: string;
}

export interface Slot {
  start_time: string;
  end_time: string;
  available: number;
}

/** Bookings that take up a place: confirmed, in progress, or held and not expired. */
export function occupying(now = new Date()): WhereOptions<ServiceBookingModel> {
  return {
    [Op.or]: [
      { status: [BookingStatusEnum.CONFIRMED, BookingStatusEnum.IN_PROGRESS] },
      {
        status: BookingStatusEnum.HELD,
        [Op.or]: [{ held_until: null }, { held_until: { [Op.gt]: now } }],
      },
    ],
  };
}

/**
 * Availability for services: a store's weekly hours and closures, each
 * service's duration and capacity, and the slots they make.
 */
@Injectable()
export class BookingService {
  constructor(private readonly sequelize: Sequelize) {}

  // ---------------------------------------------------------------------
  // Store settings (vendors)
  // ---------------------------------------------------------------------

  async hours(storeId: number) {
    const [hours, store, closures] = await Promise.all([
      StoreHoursModel.findAll({ where: { store_id: storeId }, order: [['weekday', 'ASC'], ['opens_at', 'ASC']] }),
      StoreModel.findByPk(storeId, { attributes: ['id', 'booking_cancel_cutoff_hours'] }),
      StoreClosureModel.findAll({
        where: { store_id: storeId, date: { [Op.gte]: lagosNow().date } },
        order: [['date', 'ASC']],
      }),
    ]);
    if (!store) throw new NotFoundException('Store not found');
    return {
      store_id: storeId,
      cancel_cutoff_hours: store.booking_cancel_cutoff_hours,
      // The rules slots follow, so a calendar shows only days that can have times
      booking_window: {
        max_days_ahead: maxDaysAhead(),
        min_notice_minutes: minNoticeMinutes(),
        hold_minutes: bookingHoldMinutes(),
      },
      hours: hours.map((h) => ({ weekday: h.weekday, opens_at: h.opens_at.slice(0, 5), closes_at: h.closes_at.slice(0, 5) })),
      closures: closures.map((c) => ({ date: c.date, reason: c.reason })),
    };
  }

  /** Replace the store's weekly hours. Ranges on a day must not overlap. */
  async setHours(storeId: number, ranges: HoursRange[], userId: number) {
    const byDay = new Map<number, Array<[number, number]>>();
    for (const r of ranges) {
      const open = toMinutes(r.opens_at);
      const close = toMinutes(r.closes_at);
      if (!(close > open)) throw new BadRequestException(`closes_at must be after opens_at (${r.opens_at}-${r.closes_at})`);
      const day = byDay.get(r.weekday) ?? [];
      if (day.some(([a, b]) => open < b && close > a)) {
        throw new BadRequestException(`Hours overlap on weekday ${r.weekday}`);
      }
      day.push([open, close]);
      byDay.set(r.weekday, day);
    }
    await this.sequelize.transaction(async (t) => {
      await StoreHoursModel.destroy({ where: { store_id: storeId }, transaction: t });
      await StoreHoursModel.bulkCreate(
        ranges.map((r) => ({ store_id: storeId, weekday: r.weekday, opens_at: r.opens_at, closes_at: r.closes_at }) as any),
        { transaction: t },
      );
      await this.audit(userId, 'store.hours', storeId, { ranges: ranges.length }, t);
    });
    return this.hours(storeId);
  }

  async addClosure(storeId: number, date: string, reason: string | undefined, userId: number) {
    if (!isValidDate(date)) throw new BadRequestException('date must be YYYY-MM-DD');
    await StoreClosureModel.bulkCreate([{ store_id: storeId, date, reason: reason ?? null } as any], {
      ignoreDuplicates: true,
    });
    await this.audit(userId, 'store.closure_add', storeId, { date, reason });
    return this.hours(storeId);
  }

  async removeClosure(storeId: number, date: string, userId: number) {
    await StoreClosureModel.destroy({ where: { store_id: storeId, date } });
    await this.audit(userId, 'store.closure_remove', storeId, { date });
    return this.hours(storeId);
  }

  async setCancelCutoff(storeId: number, hours: number, userId: number) {
    const store = await StoreModel.findByPk(storeId);
    if (!store) throw new NotFoundException('Store not found');
    await store.update({ booking_cancel_cutoff_hours: hours });
    await this.audit(userId, 'store.booking_cutoff', storeId, { hours });
    return this.hours(storeId);
  }

  /** Set a service's duration and capacity. */
  async configureService(vendorId: number, variantId: number, duration: number, capacity: number) {
    const variant = await ProductVariantModel.findOne({ where: { id: variantId, vendor_id: vendorId } });
    if (!variant) throw new NotFoundException('Service not found');
    const product = await ProductModel.findByPk(variant.product_id, { attributes: ['id', 'product_type'] });
    if (product?.product_type !== ProductTypeEnum.SERVICE) {
      throw new BadRequestException('Only service products have durations');
    }
    await variant.update({ service_duration_minutes: duration, service_capacity: capacity });
    return { variant_id: variant.id, duration_minutes: duration, capacity };
  }

  // ---------------------------------------------------------------------
  // Slots (public)
  // ---------------------------------------------------------------------

  async slots(storeId: number, variantId: number, date: string): Promise<{ date: string; duration_minutes: number; slots: Slot[] }> {
    const { variant, duration, capacity } = await this.bookableService(storeId, variantId);
    const candidates = await this.candidateSlots(storeId, date, duration);
    const taken = await this.takenCounts(variant.id, storeId, date, candidates);
    return {
      date,
      duration_minutes: duration,
      slots: candidates
        .map(([s, e], i) => ({ start_time: toClock(s), end_time: toClock(e), available: Math.max(0, capacity - taken[i]) }))
        .filter((s) => s.available > 0),
    };
  }

  // ---------------------------------------------------------------------
  // Holds (cart)
  // ---------------------------------------------------------------------

  /**
   * Hold a slot for a customer. Bookings for the same service and day are
   * serialised with an advisory lock, so two customers cannot both take the
   * last place.
   */
  async hold(
    customerId: number,
    storeId: number,
    variantId: number,
    date: string,
    startTime: string,
    t: Transaction,
    note?: string,
  ) {
    const { variant, duration, capacity } = await this.bookableService(storeId, variantId, t);
    await this.sequelize.query('SELECT pg_advisory_xact_lock(:a, :b)', {
      replacements: { a: variant.id, b: Number(date.replace(/-/g, '')) },
      transaction: t,
    });
    const start = toMinutes(startTime);
    const slot = (await this.candidateSlots(storeId, date, duration, t)).find(([s]) => s === start);
    if (!slot) throw new BadRequestException('That time is not bookable');
    const [taken] = await this.takenCounts(variant.id, storeId, date, [slot], t);
    if (taken >= capacity) throw new ConflictException('That time was just taken; pick another');

    return ServiceBookingModel.create(
      {
        variant_id: variant.id,
        store_id: storeId,
        customer_id: customerId,
        booking_date: date,
        start_time: toClock(slot[0]),
        end_time: toClock(slot[1]),
        status: BookingStatusEnum.HELD,
        held_until: new Date(Date.now() + bookingHoldMinutes() * 60_000),
        // The customer's note for the provider
        notes: note?.trim() || null,
      } as any,
      { transaction: t },
    );
  }

  /** Let go of a held booking (removed from the cart). */
  async release(bookingId: number, t: Transaction, reason = 'Removed from cart') {
    const booking = await ServiceBookingModel.findByPk(bookingId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!booking || booking.status !== BookingStatusEnum.HELD) return;
    await booking.update(
      { status: BookingStatusEnum.CANCELLED, cancelled_at: new Date(), cancel_reason: reason },
      { transaction: t },
    );
  }

  // ---------------------------------------------------------------------

  private async bookableService(storeId: number, variantId: number, t?: Transaction) {
    const variant = await ProductVariantModel.findOne({ where: { id: variantId, store_id: storeId }, transaction: t });
    if (!variant) throw new NotFoundException('Service not found at this store');
    const product = await ProductModel.findByPk(variant.product_id, {
      attributes: ['id', 'product_type', 'status', 'is_active', 'removed_at'],
      transaction: t,
    });
    if (!product || product.status !== ProductStatusEnum.PUBLISHED || !product.is_active || product.removed_at) {
      throw new NotFoundException('Service not found at this store');
    }
    if (product.product_type !== ProductTypeEnum.SERVICE) throw new BadRequestException('This product is not a service');
    const duration = Number(variant.service_duration_minutes);
    if (!(duration > 0)) throw new BadRequestException('This service has no duration set yet');
    const capacity = Math.max(1, Number(variant.service_capacity ?? 1));
    return { variant, duration, capacity };
  }

  /** Slots of `duration` minutes within the day's hours, later than the minimum notice. */
  private async candidateSlots(storeId: number, date: string, duration: number, t?: Transaction): Promise<Array<[number, number]>> {
    if (!isValidDate(date)) throw new BadRequestException('date must be YYYY-MM-DD');
    const now = lagosNow();
    const ahead = daysBetween(now.date, date);
    if (ahead < 0 || ahead > maxDaysAhead()) return [];
    if (await StoreClosureModel.count({ where: { store_id: storeId, date }, transaction: t })) return [];
    const ranges = await StoreHoursModel.findAll({
      where: { store_id: storeId, weekday: weekdayOf(date) },
      order: [['opens_at', 'ASC']],
      transaction: t,
    });
    const earliest = ahead === 0 ? now.minutes + minNoticeMinutes() : -1;
    const out: Array<[number, number]> = [];
    for (const r of ranges) {
      const close = toMinutes(r.closes_at);
      for (let s = toMinutes(r.opens_at); s + duration <= close; s += duration) {
        if (s >= earliest) out.push([s, s + duration]);
      }
    }
    return out;
  }

  /** How many places each slot already has taken. */
  private async takenCounts(
    variantId: number,
    storeId: number,
    date: string,
    slots: Array<[number, number]>,
    t?: Transaction,
  ): Promise<number[]> {
    if (!slots.length) return [];
    const bookings = await ServiceBookingModel.findAll({
      where: { [Op.and]: [{ variant_id: variantId, store_id: storeId, booking_date: date }, occupying()] },
      attributes: ['start_time', 'end_time'],
      transaction: t,
    });
    const spans = bookings.map((b) => [toMinutes(String(b.start_time)), toMinutes(String(b.end_time))]);
    return slots.map(([s, e]) => spans.filter(([bs, be]) => bs < e && be > s).length);
  }

  private audit(userId: number, action: string, storeId: number, values: Record<string, unknown>, t?: Transaction) {
    return AuditLogModel.create(
      { user_id: userId, action, entity: 'store', entity_id: storeId, new_values: values } as any,
      { transaction: t },
    );
  }
}
