import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomInt, timingSafeEqual } from 'crypto';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { pageMeta } from 'src/modules/money/ledger.service';
import { assertVendorStore, likePattern } from 'src/shared/listing/listing-query';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  OrderModel,
  RiderModel,
  ShipmentModel,
  StoreModel,
  UserModel,
} from 'src/infrastructure';
import { AddressModel } from 'src/infrastructure/database/models/address.model';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { OrderStatusEnum, RiderStatusEnum } from 'src/shared';

/** Orders a rider can be (re)assigned to: paid, not yet picked up. */
const ASSIGNABLE = [OrderStatusEnum.CONFIRMED, OrderStatusEnum.PROCESSING];
/** Orders on a rider's list. */
const ACTIVE = [...ASSIGNABLE, OrderStatusEnum.OUT_FOR_DELIVERY];
/** Wrong pickup codes before the rider must ask the store to confirm instead. */
const MAX_PICKUP_ATTEMPTS = 5;

/** A vendor's delivery board, in the order the work happens. */
export type VendorDeliveryState = 'to_dispatch' | 'awaiting_pickup' | 'out_for_delivery';
export type AdminDeliveryState = 'requested' | 'unassigned' | 'active';
export interface AdminDeliveryFilter {
  vendor_id?: number;
  search?: string;
}

/** Which delivery orders are in each dispatch tab (s = shipments, o = orders). */
const ADMIN_STATE_SQL: Record<AdminDeliveryState, string> = {
  requested: `o."status" IN (:assignable) AND s."rider_id" IS NULL AND s."rider_requested_at" IS NOT NULL`,
  unassigned: `o."status" IN (:assignable) AND s."rider_id" IS NULL`,
  active: `o."status" IN (:active) AND s."rider_id" IS NOT NULL`,
};

export interface VendorDeliveryFilter {
  store_id?: number;
  search?: string;
}

/** Which delivery orders are in each board column (s = shipments, o = orders). */
const DELIVERY_STATE_SQL: Record<VendorDeliveryState, string> = {
  to_dispatch: `o."status" IN (:assignable) AND s."rider_id" IS NULL`,
  awaiting_pickup: `o."status" IN (:assignable) AND s."rider_id" IS NOT NULL`,
  out_for_delivery: `o."status" = 'out_for_delivery'`,
};

const pickupCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export interface NewRider {
  email: string;
  name?: string;
  phone?: string;
}

/** Who is dispatching: a vendor (its own riders only) or a platform admin. */
export type Dispatcher = { vendorId: number; userId: number } | { admin: true; userId: number };

@Injectable()
export class RiderService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly orders: OrderService,
    private readonly notify: NotificationService,
  ) {}

  // ---------------------------------------------------------------------
  // Fleet management
  // ---------------------------------------------------------------------

  /** Make an existing account a rider: the vendor's (vendorId) or the platform's (null). */
  async create(vendorId: number | null, input: NewRider, actorId: number) {
    const user = await UserModel.findOne({ where: { email: input.email } });
    if (!user) {
      throw new NotFoundException('No account uses that email; ask the rider to sign up first');
    }
    if (await RiderModel.findOne({ where: { user_id: user.id } })) {
      throw new ConflictException('That account is already a rider');
    }
    const name = input.name?.trim() || [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username;
    const rider = await this.sequelize.transaction(async (t) => {
      const r = await RiderModel.create(
        {
          user_id: user.id,
          vendor_id: vendorId,
          name,
          phone: input.phone ?? user.phone_number ?? null,
          status: RiderStatusEnum.OFFLINE,
          is_active: true,
          created_by: actorId,
        } as any,
        { transaction: t },
      );
      await this.audit(actorId, 'rider.create', r, t);
      return r;
    });
    return present(rider);
  }

  async list(vendorId: number | null) {
    const riders = await RiderModel.findAll({ where: { vendor_id: vendorId }, order: [['name', 'ASC']] });
    return riders.map(present);
  }

  /** Switch a rider on or off. Vendors only touch their own riders. */
  async setActive(riderId: number, vendorId: number | null, isActive: boolean, actorId: number) {
    const rider = await RiderModel.findOne({ where: { id: riderId, vendor_id: vendorId } });
    if (!rider) throw new NotFoundException('Rider not found');
    if (!isActive) {
      const active = await this.activeShipments(rider.id).count();
      if (active > 0) throw new ConflictException('Reassign this rider’s deliveries first');
    }
    await this.sequelize.transaction(async (t) => {
      await rider.update(
        { is_active: isActive, status: isActive ? rider.status : RiderStatusEnum.OFFLINE },
        { transaction: t },
      );
      await this.audit(actorId, isActive ? 'rider.activate' : 'rider.deactivate', rider, t);
    });
    return present(rider);
  }

  // ---------------------------------------------------------------------
  // Dispatch
  // ---------------------------------------------------------------------

  /**
   * Give a delivery order to a rider. Vendors may pick only their own
   * riders; admins may pick a platform rider or one of the order's vendor.
   */
  async assign(orderId: number, riderId: number, by: Dispatcher) {
    await this.sequelize.transaction(async (t) => {
      const { order, shipment } = await this.lockDelivery(orderId, by, t);
      if (!ASSIGNABLE.includes(order.status as OrderStatusEnum)) {
        throw new BadRequestException('Riders can only be assigned before the order is picked up');
      }
      const rider = await RiderModel.findByPk(riderId, { transaction: t });
      const allowed =
        rider &&
        rider.is_active &&
        ('admin' in by ? rider.vendor_id === null || rider.vendor_id === order.vendor_id : rider.vendor_id === by.vendorId);
      if (!allowed) throw new NotFoundException('Rider not found');

      const previous = shipment.rider_id;
      await shipment.update(
        {
          rider_id: rider!.id,
          rider_assigned_at: new Date(),
          rider_requested_at: null,
          // A new rider gets a new code; the old one stops working.
          pickup_code: pickupCode(),
          pickup_code_attempts: 0,
        },
        { transaction: t },
      );
      if (previous && previous !== rider!.id) await this.tellRiderRemoved(previous, order, t);
      await this.audit(by.userId, 'delivery.assign', rider!, t, { order_id: order.id });
      await this.notify.toUser(
        rider!.user_id,
        'rider.assigned',
        {
          order_reference: order.order_reference,
          store_name: order.store_snapshot?.name,
          area: [order.shipping_address_snapshot?.city, order.shipping_address_snapshot?.state].filter(Boolean).join(', '),
        },
        t,
        `rider.assigned:order:${order.id}:rider:${rider!.id}:${Date.now()}`,
      );
    });
    return this.deliveryView(orderId);
  }

  async unassign(orderId: number, by: Dispatcher) {
    await this.sequelize.transaction(async (t) => {
      const { order, shipment } = await this.lockDelivery(orderId, by, t);
      if (!ASSIGNABLE.includes(order.status as OrderStatusEnum)) {
        throw new BadRequestException('The rider already has the order');
      }
      if (!shipment.rider_id) return;
      const previous = shipment.rider_id;
      await shipment.update(
        { rider_id: null, rider_assigned_at: null, pickup_code: null, pickup_code_attempts: 0 },
        { transaction: t },
      );
      await this.tellRiderRemoved(previous, order, t);
      await AuditLogModel.create(
        { user_id: by.userId, action: 'delivery.unassign', entity: 'order', entity_id: order.id } as any,
        { transaction: t },
      );
    });
    return this.deliveryView(orderId);
  }

  /** A vendor asks the platform for a rider; admins see it in their queue. */
  async requestPlatformRider(orderId: number, vendorId: number, userId: number) {
    await this.sequelize.transaction(async (t) => {
      const { order, shipment } = await this.lockDelivery(orderId, { vendorId, userId }, t);
      if (!ASSIGNABLE.includes(order.status as OrderStatusEnum)) {
        throw new BadRequestException('This order is past dispatch');
      }
      if (shipment.rider_id) throw new ConflictException('A rider is already assigned');
      await shipment.update({ rider_requested_at: shipment.rider_requested_at ?? new Date() }, { transaction: t });
    });
    return this.deliveryView(orderId);
  }

  /**
   * The vendor has packed the order: it waits at the counter for the rider.
   * A confirmed order starts processing; the assigned rider (if any) is told.
   */
  async markReady(orderId: number, vendorId: number, userId: number) {
    let riderUserId: number | null = null;
    let reference = '';
    let storeName: string | undefined;
    let startProcessing = false;
    await this.sequelize.transaction(async (t) => {
      const { order, shipment } = await this.lockDelivery(orderId, { vendorId, userId }, t);
      if (!ASSIGNABLE.includes(order.status as OrderStatusEnum)) {
        throw new BadRequestException('This order has already left the store');
      }
      if (shipment.ready_at) return;
      await shipment.update({ ready_at: new Date() }, { transaction: t });
      await AuditLogModel.create(
        { user_id: userId, action: 'delivery.ready', entity: 'order', entity_id: order.id } as any,
        { transaction: t },
      );
      startProcessing = order.status === OrderStatusEnum.CONFIRMED;
      reference = order.order_reference;
      storeName = order.store_snapshot?.name;
      if (shipment.rider_id) {
        riderUserId = (await RiderModel.findByPk(shipment.rider_id, { transaction: t }))?.user_id ?? null;
      }
    });
    if (startProcessing) await this.orders.fulfillOrder(orderId);
    if (riderUserId) {
      await this.notify.toUser(
        riderUserId,
        'rider.ready',
        { order_reference: reference, store_name: storeName },
        undefined,
        `rider.ready:order:${orderId}:rider:${riderUserId}`,
      );
    }
    return this.deliveryView(orderId);
  }

  /** The vendor handed the parcel to the assigned rider at the counter. */
  async handedToRider(orderId: number, vendorId: number, userId: number) {
    const shipment = await ShipmentModel.findOne({
      where: { order_id: orderId },
      include: [{ model: OrderModel, attributes: ['id', 'vendor_id', 'fulfillment_mode'] }],
    });
    const order: any = (shipment as any)?.order;
    if (!shipment || !order || order.vendor_id !== vendorId || order.fulfillment_mode !== 'delivery') {
      throw new NotFoundException('Order not found');
    }
    if (!shipment.rider_id) throw new BadRequestException('Assign a rider first');
    const rider = await RiderModel.findByPk(shipment.rider_id);
    await this.recordPickup(rider!, orderId, 'vendor');
    await AuditLogModel.create({ user_id: userId, action: 'delivery.handed_over', entity: 'order', entity_id: orderId } as any);
    return this.deliveryView(orderId);
  }

  /** Raw-SQL filter for the vendor's delivery orders (store, order reference). */
  private async vendorDeliveryFilters(vendorId: number, q: VendorDeliveryFilter) {
    await assertVendorStore(vendorId, q.store_id);
    const r: Record<string, unknown> = { vendorId };
    const where = [`o."vendor_id" = :vendorId`, `o."fulfillment_mode" = 'delivery'`];
    if (q.store_id) {
      where.push(`o."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    const search = q.search?.trim();
    if (search) {
      where.push(`o."order_reference" ILIKE :search`);
      r.search = likePattern(search);
    }
    return { where, r };
  }

  /** The vendor's delivery board, one page: to dispatch, waiting for the rider, or on the road. */
  async vendorQueue(vendorId: number, state: VendorDeliveryState, q: VendorDeliveryFilter & { page?: number; limit?: number } = {}) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const { where, r } = await this.vendorDeliveryFilters(vendorId, q);
    where.push(DELIVERY_STATE_SQL[state]);
    r.assignable = ASSIGNABLE;
    const sql = where.join(' AND ');
    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id" WHERE ${sql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const rows = await this.sequelize.query<{ order_id: number }>(
      `SELECT s."order_id" FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id"
        WHERE ${sql} ORDER BY s."id" ASC LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    const items = await Promise.all(rows.map((s) => this.deliveryView(s.order_id)));
    return { items, meta: pageMeta(page, limit, n) };
  }

  /** Counts for the delivery board tabs; rider_requested is the part of to_dispatch waiting for a platform rider. */
  async vendorQueueSummary(vendorId: number, q: VendorDeliveryFilter = {}) {
    const { where, r } = await this.vendorDeliveryFilters(vendorId, q);
    const [row] = await this.sequelize.query<Record<string, number>>(
      `SELECT count(*) FILTER (WHERE ${DELIVERY_STATE_SQL.to_dispatch})::int AS to_dispatch,
              count(*) FILTER (WHERE ${DELIVERY_STATE_SQL.awaiting_pickup})::int AS awaiting_pickup,
              count(*) FILTER (WHERE ${DELIVERY_STATE_SQL.out_for_delivery})::int AS out_for_delivery,
              count(*) FILTER (WHERE ${DELIVERY_STATE_SQL.to_dispatch} AND s."rider_requested_at" IS NOT NULL)::int AS rider_requested
         FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id"
        WHERE ${where.join(' AND ')}`,
      { replacements: { ...r, assignable: ASSIGNABLE }, type: QueryTypes.SELECT },
    );
    return {
      to_dispatch: row?.to_dispatch ?? 0,
      awaiting_pickup: row?.awaiting_pickup ?? 0,
      out_for_delivery: row?.out_for_delivery ?? 0,
      rider_requested: row?.rider_requested ?? 0,
    };
  }

  /** Raw-SQL filter for the dispatch queue (business, order reference). */
  private adminDeliveryFilters(q: AdminDeliveryFilter) {
    const r: Record<string, unknown> = { assignable: ASSIGNABLE, active: ACTIVE };
    const where = [`o."fulfillment_mode" = 'delivery'`];
    if (q.vendor_id) {
      where.push(`o."vendor_id" = :vendorId`);
      r.vendorId = q.vendor_id;
    }
    const search = q.search?.trim();
    if (search) {
      where.push(`o."order_reference" ILIKE :search`);
      r.search = likePattern(search);
    }
    return { where, r };
  }

  /** Admin queue, one page: delivery orders waiting for a platform rider, or in progress. */
  async adminQueue(state: AdminDeliveryState, q: AdminDeliveryFilter & { rider_id?: number; page?: number; limit?: number } = {}) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const { where, r } = this.adminDeliveryFilters(q);
    where.push(ADMIN_STATE_SQL[state]);
    if (q.rider_id && state === 'active') {
      where.push(`s."rider_id" = :riderId`);
      r.riderId = q.rider_id;
    }
    const sql = where.join(' AND ');
    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id" WHERE ${sql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const rows = await this.sequelize.query<{ order_id: number }>(
      `SELECT s."order_id" FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id"
        WHERE ${sql} ORDER BY s."id" ASC LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    const items = await Promise.all(rows.map((s) => this.deliveryView(s.order_id)));
    return { items, meta: pageMeta(page, limit, n) };
  }

  /** Counts for the dispatch tabs. */
  async adminQueueSummary(q: AdminDeliveryFilter = {}) {
    const { where, r } = this.adminDeliveryFilters(q);
    const [row] = await this.sequelize.query<Record<string, number>>(
      `SELECT count(*) FILTER (WHERE ${ADMIN_STATE_SQL.requested})::int AS requested,
              count(*) FILTER (WHERE ${ADMIN_STATE_SQL.unassigned})::int AS unassigned,
              count(*) FILTER (WHERE ${ADMIN_STATE_SQL.active})::int AS active
         FROM "shipments" s JOIN "orders" o ON o."id" = s."order_id"
        WHERE ${where.join(' AND ')}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    return { requested: row?.requested ?? 0, unassigned: row?.unassigned ?? 0, active: row?.active ?? 0 };
  }

  // ---------------------------------------------------------------------
  // The rider's own app
  // ---------------------------------------------------------------------

  async me(userId: number): Promise<RiderModel> {
    const rider = await RiderModel.findOne({ where: { user_id: userId } });
    if (!rider) throw new ForbiddenException('This account is not a rider');
    if (!rider.is_active) throw new ForbiddenException('This rider account is switched off');
    return rider;
  }

  async profile(userId: number) {
    return present(await this.me(userId));
  }

  async setStatus(userId: number, status: RiderStatusEnum.AVAILABLE | RiderStatusEnum.OFFLINE) {
    const rider = await this.me(userId);
    if (status === RiderStatusEnum.OFFLINE && (await this.activeShipments(rider.id).count()) > 0) {
      throw new ConflictException('Finish or hand back your deliveries before going offline');
    }
    await rider.update({ status });
    return present(rider);
  }

  async setLocation(userId: number, lat: number, lng: number) {
    const rider = await this.me(userId);
    await rider.update({ current_lat: lat, current_lng: lng, location_updated_at: new Date() });
    return { ok: true };
  }

  async myDeliveries(userId: number) {
    const rider = await this.me(userId);
    const shipments = await this.activeShipments(rider.id).findAll();
    return Promise.all(shipments.map((s) => this.riderView(s.order_id)));
  }

  /**
   * The rider has the parcel, proved by the code the store gave them at the
   * counter. The order goes out for delivery and the customer gets their code.
   */
  async pickup(userId: number, orderId: number, code: string) {
    const rider = await this.me(userId);
    await this.checkPickupCode(rider, orderId, code);
    await this.recordPickup(rider, orderId, 'rider');
    return this.riderView(orderId);
  }

  private async checkPickupCode(rider: RiderModel, orderId: number, code: string) {
    // Count the attempt in its own transaction, so a wrong code still counts.
    const ok = await this.sequelize.transaction(async (t) => {
      const shipment = await ShipmentModel.findOne({
        where: { order_id: orderId, rider_id: rider.id },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!shipment) throw new NotFoundException('Delivery not found');
      if (shipment.picked_up_at) throw new BadRequestException('This order is already picked up');
      if (!shipment.pickup_code) throw new BadRequestException('Ask the store for the pickup code');
      if (shipment.pickup_code_attempts >= MAX_PICKUP_ATTEMPTS) {
        throw new ForbiddenException('Too many wrong codes. Ask the store to confirm the handover in Shop Admin.');
      }
      const match =
        code.length === shipment.pickup_code.length &&
        timingSafeEqual(Buffer.from(code), Buffer.from(shipment.pickup_code));
      if (!match) await shipment.increment('pickup_code_attempts', { transaction: t });
      return match;
    });
    if (!ok) throw new BadRequestException('That pickup code is not right');
  }

  /** Out for delivery with this rider; recorded by the rider (code) or the vendor (handover). */
  private async recordPickup(rider: RiderModel, orderId: number, by: 'rider' | 'vendor') {
    const shipment = await this.assignedShipment(rider, orderId);
    if (shipment.picked_up_at) throw new BadRequestException('This order is already picked up');
    const order = await this.orders.findOrderById(orderId);
    if (order.status === OrderStatusEnum.CONFIRMED) await this.orders.fulfillOrder(orderId);
    else if (order.status !== OrderStatusEnum.PROCESSING) {
      throw new BadRequestException('This order is not waiting for pickup');
    }
    const carrier = rider.vendor_id === null ? 'Ojalanta rider' : `${order.store_snapshot?.name ?? 'Store'} rider`;
    await this.orders.shipOrder(orderId, `RIDER-${rider.id}-${orderId}`, carrier, rider.id);
    await shipment.update({ picked_up_at: new Date(), picked_up_by: by, pickup_code: null });
    await rider.update({ status: RiderStatusEnum.BUSY });
  }

  private async tellRiderRemoved(riderId: number, order: OrderModel, t: Transaction) {
    const rider = await RiderModel.findByPk(riderId, { transaction: t });
    if (!rider) return;
    await this.notify.toUser(
      rider.user_id,
      'rider.unassigned',
      { order_reference: order.order_reference, store_name: order.store_snapshot?.name },
      t,
      `rider.unassigned:order:${order.id}:rider:${rider.id}:${Date.now()}`,
    );
  }

  /** Delivered, with the code the customer gives the rider. */
  async deliver(userId: number, orderId: number, code: string) {
    const rider = await this.me(userId);
    await this.assignedShipment(rider, orderId);
    await this.orders.deliverOrder(orderId, { by: 'rider', code, actorId: userId });
    if ((await this.activeShipments(rider.id).count()) === 0) {
      await rider.update({ status: RiderStatusEnum.AVAILABLE });
    }
    return { delivered: true, order_id: orderId };
  }

  // ---------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------

  /** For vendors and admins. */
  async deliveryView(orderId: number) {
    const shipment = await ShipmentModel.findOne({
      where: { order_id: orderId },
      include: [{ model: RiderModel }],
    });
    const order = await OrderModel.findByPk(orderId, {
      attributes: ['id', 'order_reference', 'status', 'vendor_id', 'store_snapshot', 'shipping_address_snapshot', 'created_at'],
    });
    return {
      order_id: orderId,
      order_reference: order?.order_reference,
      status: order?.status,
      vendor_id: order?.vendor_id,
      store_name: order?.store_snapshot?.name,
      area: [order?.shipping_address_snapshot?.city, order?.shipping_address_snapshot?.state].filter(Boolean).join(', '),
      rider: shipment?.rider ? present(shipment.rider) : null,
      rider_requested_at: shipment?.rider_requested_at ?? null,
      rider_assigned_at: shipment?.rider_assigned_at ?? null,
      picked_up_at: shipment?.picked_up_at ?? null,
      picked_up_by: shipment?.picked_up_by ?? null,
      ready_at: shipment?.ready_at ?? null,
      /** Read to the rider at the counter. Vendors and admins only; never in the rider's view. */
      pickup_code: shipment?.picked_up_at ? null : (shipment?.pickup_code ?? null),
      placed_at: (order as any)?.created_at ?? null,
    };
  }

  /** For the rider: where to collect and where to deliver. No prices. */
  private async riderView(orderId: number) {
    const order = await OrderModel.findByPk(orderId, {
      include: [
        {
          model: StoreModel,
          attributes: ['id', 'name'],
          include: [{ model: AddressModel, attributes: ['address_line1', 'address_line2', 'contact_phone', 'latitude', 'longitude'] }],
        },
      ],
    });
    if (!order) throw new NotFoundException('Order not found');
    const a = order.shipping_address_snapshot;
    const store: any = order.store;
    const shipment = await ShipmentModel.findOne({ where: { order_id: orderId }, attributes: ['ready_at', 'picked_up_at'] });
    return {
      order_id: order.id,
      order_reference: order.order_reference,
      status: order.status,
      pickup: {
        store_name: store?.name ?? order.store_snapshot?.name,
        address: [store?.address?.address_line1, store?.address?.address_line2].filter(Boolean).join(', ') || null,
        phone: store?.address?.contact_phone ?? null,
        lat: store?.address?.latitude ?? null,
        lng: store?.address?.longitude ?? null,
      },
      dropoff: {
        name: a?.name ?? order.customer_snapshot?.name,
        phone: a?.phone ?? order.customer_snapshot?.phone ?? null,
        address: [a?.street, a?.city, a?.state].filter(Boolean).join(', '),
        lat: a?.lat ?? null,
        lng: a?.lng ?? null,
      },
      /** Packed and waiting at the store */
      ready: !!shipment?.ready_at,
      picked_up_at: shipment?.picked_up_at ?? null,
      handover:
        order.status === OrderStatusEnum.OUT_FOR_DELIVERY
          ? 'Ask the customer for their 6-digit code'
          : 'At the store, ask for the pickup code and enter it here',
    };
  }

  // ---------------------------------------------------------------------

  private activeShipments(riderId: number) {
    const query = {
      where: { rider_id: riderId },
      include: [{ model: OrderModel, where: { status: ACTIVE }, attributes: ['id'] }],
    };
    return {
      count: () => ShipmentModel.count(query),
      findAll: () => ShipmentModel.findAll({ ...query, order: [['rider_assigned_at', 'ASC']] }),
    };
  }

  private async assignedShipment(rider: RiderModel, orderId: number) {
    const shipment = await ShipmentModel.findOne({ where: { order_id: orderId, rider_id: rider.id } });
    if (!shipment) throw new NotFoundException('Delivery not found');
    return shipment;
  }

  /** Lock the order and its shipment; vendors only reach their own delivery orders. */
  private async lockDelivery(orderId: number, by: Dispatcher, t: Transaction) {
    const order = await OrderModel.findByPk(orderId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!order || ('vendorId' in by && order.vendor_id !== by.vendorId)) {
      throw new NotFoundException('Order not found');
    }
    if (order.fulfillment_mode !== 'delivery') {
      throw new BadRequestException('Only delivery orders have riders');
    }
    let shipment = await ShipmentModel.findOne({ where: { order_id: orderId }, transaction: t, lock: t.LOCK.UPDATE });
    if (!shipment) {
      shipment = await ShipmentModel.create({ order_id: orderId, status: 'pending' } as any, { transaction: t });
    }
    return { order, shipment };
  }

  private audit(userId: number, action: string, rider: RiderModel, t: Transaction, extra: Record<string, unknown> = {}) {
    return AuditLogModel.create(
      {
        user_id: userId,
        action,
        entity: 'rider',
        entity_id: rider.id,
        new_values: { vendor_id: rider.vendor_id, name: rider.name, is_active: rider.is_active, ...extra },
      } as any,
      { transaction: t },
    );
  }
}

export function present(r: RiderModel) {
  return {
    id: r.id,
    user_id: r.user_id,
    vendor_id: r.vendor_id,
    fleet: r.vendor_id === null ? 'platform' : 'vendor',
    name: r.name,
    phone: r.phone,
    status: r.status,
    is_active: r.is_active,
    location:
      r.current_lat !== null && r.current_lat !== undefined
        ? { lat: Number(r.current_lat), lng: Number(r.current_lng), updated_at: r.location_updated_at }
        : null,
  };
}
