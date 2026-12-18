import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Op, Transaction } from 'sequelize';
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

      await shipment.update(
        { rider_id: rider!.id, rider_assigned_at: new Date(), rider_requested_at: null },
        { transaction: t },
      );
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
      await shipment.update({ rider_id: null, rider_assigned_at: null }, { transaction: t });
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

  /** Admin queue: delivery orders waiting for a platform rider, or in progress. */
  async adminQueue(state: 'requested' | 'unassigned' | 'active') {
    const where: Record<string, unknown> = {};
    let statuses = ASSIGNABLE;
    if (state === 'requested') Object.assign(where, { rider_requested_at: { [Op.ne]: null }, rider_id: null });
    if (state === 'unassigned') Object.assign(where, { rider_id: null });
    if (state === 'active') {
      Object.assign(where, { rider_id: { [Op.ne]: null } });
      statuses = ACTIVE;
    }
    const shipments = await ShipmentModel.findAll({
      where,
      include: [
        { model: OrderModel, where: { status: statuses, fulfillment_mode: 'delivery' }, attributes: ['id'] },
      ],
      order: [['id', 'ASC']],
      limit: 200,
    });
    return Promise.all(shipments.map((s) => this.deliveryView(s.order_id)));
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

  /** The rider has the parcel: the order goes out for delivery and the customer gets the code. */
  async pickup(userId: number, orderId: number) {
    const rider = await this.me(userId);
    const shipment = await this.assignedShipment(rider, orderId);
    const order = await this.orders.findOrderById(orderId);
    if (order.status === OrderStatusEnum.CONFIRMED) await this.orders.fulfillOrder(orderId);
    else if (order.status !== OrderStatusEnum.PROCESSING) {
      throw new BadRequestException('This order is not waiting for pickup');
    }
    const carrier = rider.vendor_id === null ? 'Ojalanta rider' : `${order.store_snapshot?.name ?? 'Store'} rider`;
    await this.orders.shipOrder(orderId, `RIDER-${rider.id}-${orderId}`, carrier, rider.id);
    await shipment.update({ picked_up_at: new Date() });
    await rider.update({ status: RiderStatusEnum.BUSY });
    return this.riderView(orderId);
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
      attributes: ['id', 'order_reference', 'status', 'vendor_id', 'store_snapshot', 'shipping_address_snapshot'],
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
      handover: order.status === OrderStatusEnum.OUT_FOR_DELIVERY ? "Ask the customer for their 6-digit code" : null,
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
