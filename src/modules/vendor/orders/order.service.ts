import { dropRemovedVariantLines } from 'src/modules/storefront/cart/remove-variants-from-carts';
import {
  customerActor,
  MovementActor,
  SYSTEM_ACTOR,
  vendorUserActor,
} from '../inventory/inventory-ledger.service';
import { InventoryActorTypeEnum } from 'src/shared';
import { AttributionDto, attributionMetadata } from './dto/attribution.dto';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
// src/modules/order/order.service.ts
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Transaction, Op, WhereOptions, literal } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { nanoid } from 'nanoid';

import { FlutterwavePaymentProvider } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { toTxRef } from './payments/tx-ref';
import { assertTransition } from './order-transitions';
import { orderItemName } from './order-item-name';
import { orderInvoice, orderTrackingView } from './order-views';
import { lagosInstant, toClock, toMinutes } from 'src/modules/bookings/booking-time';
import { LedgerService } from 'src/modules/money/ledger.service';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { RefundModel } from 'src/infrastructure/database/models/refund.model';
import { SELLING_STORE_STATUS } from 'src/infrastructure/database/selling-vendor';
import { CustomerService } from 'src/modules/user/customer/customer.service';
import { AddressService } from 'src/modules/user/addresses/address.service';

import {
  CartModel,
  CartItemModel,
  CheckoutSessionModel,
  OrderModel,
  OrderItemModel,
  ProductVariantModel,
  ProductModel,
  StoreModel,
  VendorModel,
  ServiceBookingModel,
  ShipmentModel,
  ShipmentEventModel,
  OrderStatusHistoryModel,
  CustomerModel,
  UserModel,
  InventoryReservationModel,
  RiderModel,
  AddressModel,
  CityModel,
  StateModel,
  CountryModel,
  DigitalFileModel,
  SELLING_VENDOR_STATUS,
} from 'src/infrastructure';

import {
  OrderRepository,
  OrderItemRepository,
  CheckoutSessionRepository,
  CartRepository,
  ServiceBookingRepository,
  ShipmentRepository,
  ShipmentEventRepository,
  OrderStatusHistoryRepository,
  DigitalDeliveryRepository,
  VariantRepository,
  InventoryRepository,
  InventoryReservationRepository,
  VendorRepository,
  StoreRepository,
} from 'src/infrastructure/database/repositories';

import { clientVendorScope } from 'src/shared/logging/request-context';

/** Orders limited to the vendor of the calling API client, if any. */
const clientVendorWhere = () => {
  const scope = clientVendorScope();
  return scope === undefined ? {} : { vendor_id: scope };
};

import {
  OrderStatusEnum,
  OrderItemStatusEnum,
  PaymentStatusEnum,
  PaymentProviderEnum,
  FulfillmentTypeEnum,
  InventoryReservationStatusEnum as ReservationStatusEnum,
  BookingStatusEnum,
  CartStatusEnum,
  ProductStatusEnum,
} from 'src/shared';

import { CreateOrderDto, OrderItemDto } from './dto/create-order.dto';
import { AddressSnapshot } from './dto/address-snapshot.dto';
import { InventoryReservationService } from '../inventory/inventory-reservation.service';
import { DomainsService } from '../domains/domains.service';
import { hostFromOrigin } from '../domains/hostname';
import { currentRequestOrigin } from 'src/shared/logging/request-context';
import { koboStr, koboToNaira, priceOrder, sumOrders, toKobo } from 'src/modules/money/financial-calculator';
import { commissionRateOf, isTaxable, loadFeeSettings, platformFeeBearerFor } from 'src/modules/money/fee-settings';

// ============================================================
// ORDER SERVICE
// ============================================================
// Invariants:
//   - CheckoutSession = payment shell (1 per attempt, 1 payment)
//   - Order           = fulfillment unit (1 per vendor+store)
//   - OrderItem       = belongs to Order only
//   - Inventory       = one row per variant; stock + reserved counters
//   - Reservations    = HELD → COMMITTED | RELEASED
//   - Money is DECIMAL in DB. Sequelize returns strings. We only convert
//     via toMoney() at the boundary and store strings back.
//   - Snapshots are immutable after creation
// ============================================================

const CHECKOUT_TTL_MS = 30 * 60 * 1000;
/**
 * How long after a checkout's expires_at a payment already started may
 * still land before the checkout (and its stock) is released.
 */
export const CHECKOUT_PAYMENT_GRACE_MS = 15 * 60 * 1000;
const CURRENCY = 'NGN';

function envAmount(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// ------------------------------------------------------------
// Money helpers
// ------------------------------------------------------------
const toMoney = (v: string | number | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;
const moneyStr = (n: number): string => round2(n).toFixed(2);

/**
 * Who hands an order over, for delivery and pickup. Vendors and riders must
 * enter the customer's handover code; the customer, a platform admin
 * (audited) and the auto-confirm sweep do not.
 */
export type HandoverActor =
  | { by: 'vendor' | 'rider'; code: string; actorId: number | null }
  | { by: 'customer' | 'admin' | 'system'; actorId: number | null; reason?: string };

/** Wrong handover codes allowed before the code must be re-sent. */
export const HANDOVER_MAX_ATTEMPTS = 5;
const HANDOVER_RESEND_SECONDS = 60;

export const handoverHash = (orderId: number, code: string) =>
  createHash('sha256').update(`${orderId}:${code}`).digest('hex');

/** POST /orders/checkout/quote (contract C1): money as strings with 2 decimals. */
/**
 * What checking out the cart would charge. `customer_fee` (the platform
 * fee, when the customer pays it) and `service_charge` are only what the
 * customer pays ("0.00" when the vendor bears them); `vat_rate` is the rate
 * applied (fraction, "0.0750").
 */
export interface CheckoutQuote {
  currency: string;
  subtotal: string;
  tax: string;
  shipping: string;
  customer_fee: string;
  service_charge: string;
  total: string;
  orders: Array<{
    vendor_id: number;
    vendor_name: string;
    fulfillment_mode: string;
    subtotal: string;
    tax: string;
    vat_rate: string;
    shipping: string;
    customer_fee: string;
    service_charge: string;
    total: string;
  }>;
}

/**
 * Take the vendor row lock before creating a refund for one of its orders.
 * Lock order: order -> vendor (refunds), payout -> vendor (approval); no
 * other row lock is taken after the vendor's, so this can't deadlock.
 * FOR NO KEY UPDATE: it excludes the other refund/approval/payout-request
 * locks but not the key-share lock inserting an order for the vendor takes,
 * so checkouts are not held up.
 */
export async function lockVendorForRefund(vendorId: number, t: Transaction): Promise<void> {
  await VendorModel.findByPk(vendorId, { attributes: ['id'], paranoid: false, transaction: t, lock: t.LOCK.NO_KEY_UPDATE });
}


/** Who a cancellation's stock movement is attributed to. Vendor cancels carry the vendor id, not a user. */
function stockActor(actorType: string, actorId: number | null): MovementActor {
  if (actorType === 'customer') return customerActor(actorId);
  if (actorType === 'vendor') return vendorUserActor(null);
  if (actorType === 'admin' || actorType === 'platform_admin') {
    return { type: InventoryActorTypeEnum.PLATFORM_ADMIN, id: actorId };
  }
  return SYSTEM_ACTOR;
}
@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private readonly ledger: LedgerService,
    private readonly notify: NotificationService,
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly customerService: CustomerService,
    private readonly addressService: AddressService,
    private readonly reservationService: InventoryReservationService,
    private readonly sequelize: Sequelize,

    private readonly checkoutSessionRepo: CheckoutSessionRepository,
    private readonly orderRepo: OrderRepository,
    private readonly orderItemRepo: OrderItemRepository,
    private readonly cartRepo: CartRepository,
    private readonly inventoryRepo: InventoryRepository,
    private readonly inventoryReservationRepo: InventoryReservationRepository,
    private readonly serviceBookingRepo: ServiceBookingRepository,
    private readonly shipmentRepo: ShipmentRepository,
    private readonly shipmentEventRepo: ShipmentEventRepository,
    private readonly orderStatusHistoryRepo: OrderStatusHistoryRepository,
    private readonly digitalDeliveryRepo: DigitalDeliveryRepository,
    private readonly vendorRepo: VendorRepository,
    private readonly storeRepo: StoreRepository,
    private readonly variantRepo: VariantRepository,
    @Optional() private readonly domains?: DomainsService,
  ) { }

  // ============================================================
  // CHECKOUT CREATION
  // ============================================================

  async createCheckoutFromCart(
    customerId: number,
    shippingAddressId: number | undefined,
    idempotencyKey: string,
    attribution?: AttributionDto,
  ): Promise<{
    checkout_session: CheckoutSessionModel;
    orders: OrderModel[];
    payment_url: string | null;
  }> {
    const existing = await this.checkoutSessionRepo.findOne({
      where: { idempotency_key: idempotencyKey },
      include: [
        {
          model: OrderModel,
          as: 'orders',
          include: [{ model: OrderItemModel, as: 'items' }],
        },
      ],
    });
    if (existing) {
      this.logger.warn(`Idempotency key ${idempotencyKey} reused`);
      return {
        checkout_session: existing,
        orders: existing.orders ?? [],
        payment_url: null,
      };
    }

    // A cart of bookings only needs no delivery address (checked below).
    const shippingAddress = shippingAddressId
      ? await this.addressService.getCustomerSnapshotOrThrow(shippingAddressId, customerId)
      : null;
    const billingAddress = shippingAddress;

    const { sessionId } = await this.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      async (t) => {
        const cart = await this.loadActiveCartForCheckout(customerId, t);
        this.assertCartCanCheckOut(cart, shippingAddress);

        const session = await this.checkoutSessionRepo.createWithTransaction(
          {
            idempotency_key: idempotencyKey,
            checkout_reference: this.generateCheckoutReference(),
            customer_id: customerId,
            cart_id: cart.id,
            metadata: attributionMetadata(attribution),
            subtotal: '0.00',
            tax_amount: '0.00',
            shipping_amount: '0.00',
            discount_amount: '0.00',
            total_amount: '0.00',
            refunded_amount: '0.00',
            currency: CURRENCY,
            payment_status: PaymentStatusEnum.PENDING,
            expires_at: new Date(Date.now() + CHECKOUT_TTL_MS),
          } as any,
          t,
        );

        // Booked times stay held while the customer pays.
        const bookingIds = cart.items.map((i) => i.service_booking_id).filter(Boolean);
        if (bookingIds.length) {
          await ServiceBookingModel.update(
            { held_until: new Date(session.expires_at!.getTime() + CHECKOUT_PAYMENT_GRACE_MS) } as any,
            { where: { id: bookingIds, status: BookingStatusEnum.HELD }, transaction: t },
          );
        }

        const groups = this.groupCartItemsByVendorAndStore(cart.items);
        const created: OrderModel[] = [];
        for (const group of groups) {
          const order = await this.createFulfillmentOrder(
            session.id,
            customerId,
            group,
            shippingAddress,
            billingAddress,
            t,
          );
          created.push(order);
        }

        // The session charges exactly what its orders add up to
        await session.update(sumOrders(created), { transaction: t });

        await cart.update(
          { status: CartStatusEnum.CONVERTED },
          { transaction: t },
        );

        return { sessionId: session.id };
      },
    );

    const session = await this.checkoutSessionRepo.findById(sessionId);
    if (!session) throw new NotFoundException('Checkout session vanished');

    // If payment init fails, release reservations so inventory is not stuck.
    let paymentUrl: string;
    try {
      paymentUrl = await this.initializePayment(session, shippingAddress);
    } catch (err) {
      this.logger.error(
        `Payment init failed for session ${session.id}: ${(err as Error).message}`,
      );
      await this.failCheckoutSafely(
        session.id,
        `Payment initialization failed: ${(err as Error).message}`,
      );
      throw err;
    }

    const orders = await this.orderRepo.findAll({
      where: { checkout_session_id: sessionId },
      order: [['id', 'ASC']],
    });

    return { checkout_session: session, orders, payment_url: paymentUrl };
  }

  /**
   * What checking out the active cart would charge now, per vendor order and
   * in total, using the same checks and calculation as
   * createCheckoutFromCart. Reserves and writes nothing.
   */
  async quoteCheckoutFromCart(
    customerId: number,
    shippingAddressId?: number,
  ): Promise<CheckoutQuote> {
    const shippingAddress = shippingAddressId
      ? await this.addressService.getCustomerSnapshotOrThrow(shippingAddressId, customerId)
      : null;
    return this.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ, readOnly: true } as any,
      async (t) => {
        const cart = await this.loadActiveCartForCheckout(customerId, t, false);
        this.assertCartCanCheckOut(cart, shippingAddress);
        const orders: CheckoutQuote['orders'] = [];
        for (const group of this.groupCartItemsByVendorAndStore(cart.items)) {
          const { vendor, fulfillmentMode, charges: c } = await this.priceGroup(group, t);
          orders.push({
            vendor_id: vendor.id,
            vendor_name: vendor.business_name ?? 'Vendor',
            fulfillment_mode: fulfillmentMode,
            subtotal: koboStr(c.subtotal),
            tax: koboStr(c.tax),
            vat_rate: c.vatRate.toFixed(4),
            shipping: koboStr(c.shipping),
            customer_fee: koboStr(c.customerFee),
            service_charge: koboStr(c.serviceChargeBearer === 'customer' ? c.serviceCharge : 0),
            total: koboStr(c.total),
          });
        }
        const sumOf = (k: 'customer_fee' | 'service_charge') =>
          koboStr(orders.reduce((n, o) => n + toKobo(o[k]), 0));
        // Summed as the checkout session sums the orders it creates
        const sum = sumOrders(
          orders.map((o) => ({ subtotal: o.subtotal, tax_amount: o.tax, shipping_amount: o.shipping, total_amount: o.total })),
        );
        return {
          currency: CURRENCY,
          subtotal: sum.subtotal,
          tax: sum.tax_amount,
          shipping: sum.shipping_amount,
          customer_fee: sumOf('customer_fee'),
          service_charge: sumOf('service_charge'),
          total: sum.total_amount,
          orders,
        };
      },
    );
  }

  /** The cart can be checked out as it is: an address if anything is delivered, live holds. */
  private assertCartCanCheckOut(cart: CartModel, shippingAddress: AddressSnapshot | null): void {
    if (
      !shippingAddress &&
      cart.items.some((i: any) => this.resolveFulfillmentType(i.variant) !== FulfillmentTypeEnum.SERVICE)
    ) {
      throw new BadRequestException('Choose a delivery address: some items in your cart are delivered');
    }
    this.validateCartReservations(cart.items);
  }

  async createCheckoutFromItems(dto: CreateOrderDto): Promise<{
    checkout_session: CheckoutSessionModel;
    orders: OrderModel[];
    payment_url: string | null;
  }> {
    if (!dto.items?.length) {
      throw new BadRequestException('Order must contain at least one item');
    }

    const existing = await this.checkoutSessionRepo.findOne({
      where: { idempotency_key: dto.idempotency_key },
      include: [{ model: OrderModel, as: 'orders' }],
    });
    if (existing) {
      return {
        checkout_session: existing,
        orders: existing.orders ?? [],
        payment_url: null,
      };
    }

    const shippingAddress = await this.addressService.getCustomerSnapshotOrThrow(
      dto.address_id,
      dto.customer_id,
    );
    const billingAddress = shippingAddress;

    const { sessionId } = await this.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      async (t) => {
        const reservationByVariantId = await this.reservationService.reserveItems(
          dto.items.map((i) => ({
            variant_id: i.variant_id,
            quantity: i.quantity,
          })),
          t,
          customerActor(dto.customer_id),
        );

        const session = await this.checkoutSessionRepo.createWithTransaction(
          {
            idempotency_key: dto.idempotency_key,
            checkout_reference: this.generateCheckoutReference(),
            customer_id: dto.customer_id,
            cart_id: (dto as any).cart_id ?? null,
            metadata: attributionMetadata(dto.attribution),
            subtotal: '0.00',
            tax_amount: '0.00',
            shipping_amount: '0.00',
            discount_amount: '0.00',
            total_amount: '0.00',
            refunded_amount: '0.00',
            currency: CURRENCY,
            payment_status: PaymentStatusEnum.PENDING,
            expires_at: new Date(Date.now() + CHECKOUT_TTL_MS),
          } as any,
          t,
        );

        const groups = this.groupItemsByVendorAndStore(dto.items);
        const created: OrderModel[] = [];

        for (const group of groups) {
          const order = await this.createFulfillmentOrder(
            session.id,
            dto.customer_id,
            group,
            shippingAddress,
            billingAddress,
            t,
          );
          created.push(order);

          await this.linkReservationsToOrderItems(
            order.id,
            reservationByVariantId,
            t,
          );
        }

        await this.checkoutSessionRepo.updateWithTransaction(session.id, sumOrders(created) as any, t);

        return { sessionId: session.id };
      },
    );

    const session = await this.checkoutSessionRepo.findById(sessionId);
    if (!session) throw new NotFoundException('Checkout session vanished');

    let paymentUrl: string;
    try {
      paymentUrl = await this.initializePayment(session, shippingAddress);
    } catch (err) {
      this.logger.error(
        `Payment init failed for session ${session.id}: ${(err as Error).message}`,
      );
      await this.failCheckoutSafely(
        session.id,
        `Payment initialization failed: ${(err as Error).message}`,
      );
      throw err;
    }

    const orders = await this.orderRepo.findAll({
      where: { checkout_session_id: sessionId },
      order: [['id', 'ASC']],
    });

    return { checkout_session: session, orders, payment_url: paymentUrl };
  }

  // ============================================================
  // PAYMENT CONFIRMATION / FAILURE
  // ============================================================

  async confirmCheckoutPayment(
    checkoutSessionId: number,
    paymentReference: string,
    provider: PaymentProviderEnum,
    providerPayload?: Record<string, unknown>,
  ): Promise<{ confirmed: boolean; payment_reference: string | null }> {
    const result = await this.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      async (t) => {
        const session = await this.checkoutSessionRepo.findById(
          checkoutSessionId,
          {
            // Lock only the checkoutsession row: Postgres rejects FOR UPDATE
            // on the nullable side of the outer joins the includes add.
            lock: { level: t.LOCK.UPDATE, of: CheckoutSessionModel },
            transaction: t,
            include: [
              {
                model: OrderModel,
                as: 'orders',
                include: [
                  {
                    model: OrderItemModel,
                    as: 'items',
                  },
                  { model: VendorModel, as: 'vendor' },
                  { model: StoreModel, as: 'store' },
                ],
              },
            ],
          },
        );

        if (!session) throw new NotFoundException('Checkout session not found');

        if (session.payment_status === PaymentStatusEnum.PAID) {
          // Paid meanwhile (e.g. a concurrent payment won the lock). The
          // caller compares references: another transaction is a duplicate.
          this.logger.warn(`Session ${checkoutSessionId} already paid`);
          return { confirmed: false, payment_reference: session.payment_reference ?? null };
        }
        if (
          session.payment_status === PaymentStatusEnum.FAILED ||
          session.payment_status === PaymentStatusEnum.CANCELLED ||
          session.payment_status === PaymentStatusEnum.REFUNDED ||
          session.payment_status === PaymentStatusEnum.PARTIALLY_REFUNDED ||
          session.payment_status === PaymentStatusEnum.EXPIRED
        ) {
          throw new BadRequestException(
            `Cannot confirm payment for session in state ${session.payment_status}`,
          );
        }

        // ---- Sanity: sum of orders must equal session total ----
        const ordersTotal = (session.orders ?? []).reduce(
          (sum, o) => sum + toMoney(o.total_amount),
          0,
        );
        const sessionTotal = toMoney(session.total_amount);
        if (Math.abs(ordersTotal - sessionTotal) > 0.01) {
          this.logger.error(
            `Session ${session.id} total mismatch: session=${sessionTotal} orders=${ordersTotal}`,
          );
          throw new Error(
            `Session ${session.id} total mismatch: session=${sessionTotal} orders=${ordersTotal}`,
          );
        }

        const now = new Date();
        await session.update(
          {
            payment_status: PaymentStatusEnum.PAID,
            payment_reference: paymentReference,
            payment_provider: provider,
            paid_at: now,
            payment_metadata: providerPayload ?? null,
          },
          { transaction: t },
        );

        for (const order of session.orders ?? []) {
          for (const item of order.items ?? []) {
            await this.applyFulfillmentOnPaid(item, t);
          }

          await order.update(
            {
              status: OrderStatusEnum.CONFIRMED,
              paid_at: now,
              amount_paid: order.total_amount,
            },
            { transaction: t },
          );

          if (
            order.fulfillment_mode === 'delivery' ||
            order.fulfillment_mode === 'pickup'
          ) {
            await this.shipmentRepo.createWithTransaction(
              { order_id: order.id, status: 'pending' } as any,
              t,
            );
          }

          await this.logStatusHistory(
            order.id,
            OrderStatusEnum.CONFIRMED,
            'Payment confirmed',
            'system',
            null,
            t,
          );
          await this.notify.orderPaid(order, t);
          if (order.fulfillment_mode === 'appointment') {
            await this.sendAppointmentCode(order, t);
          }
          if (order.fulfillment_mode === 'digital') {
            await this.completeDigitalOrder(order, t);
          }
        }
        return { confirmed: true, payment_reference: paymentReference };
      },
    );

    if (result.confirmed) this.logger.log(`Checkout ${checkoutSessionId} confirmed`);
    return result;
  }

  async handlePaymentFailure(
    checkoutSessionId: number,
    reason: string,
    failureCode?: string,
  ): Promise<void> {
    await this.sequelize.transaction(async (t) => {
      const session = await this.checkoutSessionRepo.findById(
        checkoutSessionId,
        {
          // Lock only the checkoutsession row: Postgres rejects FOR UPDATE
          // on the nullable side of the outer joins the includes add.
          lock: { level: t.LOCK.UPDATE, of: CheckoutSessionModel },
          transaction: t,
          include: [
            {
              model: OrderModel,
              as: 'orders',
              include: [
                {
                  model: OrderItemModel,
                  as: 'items',
                  include: [
                    {
                      model: InventoryReservationModel,
                      as: 'inventory_reservation',
                    },
                    { model: ServiceBookingModel, as: 'service_booking' },
                  ],
                },
              ],
            },
          ],
        },
      );

      if (!session) return;

      if (
        session.payment_status === PaymentStatusEnum.PAID ||
        session.payment_status === PaymentStatusEnum.REFUNDED ||
        session.payment_status === PaymentStatusEnum.PARTIALLY_REFUNDED ||
        session.payment_status === PaymentStatusEnum.EXPIRED
      ) {
        this.logger.warn(
          `Ignoring payment failure for session ${checkoutSessionId} in state ${session.payment_status}`,
        );
        return;
      }

      const now = new Date();
      await session.update(
        {
          payment_status: PaymentStatusEnum.FAILED,
          failed_at: now,
          failure_code: failureCode ?? null,
          failure_message: reason,
        },
        { transaction: t },
      );

      for (const order of session.orders ?? []) {
        await this.releaseOrderHolds(order, t, 'payment_failed');

        await order.update(
          { status: OrderStatusEnum.PAYMENT_FAILED },
          { transaction: t },
        );

        await this.logStatusHistory(
          order.id,
          OrderStatusEnum.PAYMENT_FAILED,
          `Payment failed: ${reason}`,
          'system',
          null,
          t,
        );
      }
    });
  }

  async retryPayment(
    checkoutSessionId: number,
  ): Promise<{ payment_url: string }> {
    const session = await this.checkoutSessionRepo.findById(checkoutSessionId, {
      include: [{ model: CustomerModel, as: 'customer' }],
    });
    if (!session) throw new NotFoundException('Checkout session not found');
    if (session.payment_status === PaymentStatusEnum.PAID) {
      throw new BadRequestException('Already paid');
    }
    // Failed/cancelled/expired checkouts have released their stock: the
    // customer must check out again rather than pay for them.
    if (
      session.payment_status !== PaymentStatusEnum.PENDING &&
      session.payment_status !== PaymentStatusEnum.PROCESSING
    ) {
      throw new BadRequestException(
        `Checkout is ${session.payment_status}; please check out again`,
      );
    }
    if (session.expires_at && session.expires_at < new Date()) {
      throw new BadRequestException('Checkout session expired');
    }

    const firstOrder = await this.orderRepo.findOne({
      where: { checkout_session_id: checkoutSessionId },
      order: [['id', 'ASC']],
    });

    const address =
      (firstOrder?.shipping_address_snapshot as AddressSnapshot) ?? null;

    const paymentUrl = await this.initializePayment(session, address);
    return { payment_url: paymentUrl };
  }

  // ============================================================
  // REFUNDS
  // ============================================================

  /**
   * Record money that has gone back to the customer (a completed refund).
   * Partial refunds keep the order's lifecycle status; a full refund marks
   * it refunded (a cancelled order stays cancelled). The vendor's ledger is
   * debited if the sale was already credited. Call inside the transaction
   * that completes the refund.
   */
  async recordRefund(
    orderId: number,
    refundId: number,
    amount: number,
    note: string,
    actorId: number | null,
    t: Transaction,
  ): Promise<OrderModel> {
    if (!(amount > 0)) throw new BadRequestException('Refund amount must be > 0');
    const order = await this.orderRepo.findById(orderId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);

    const already = toMoney(order.amount_refunded);
    const paid = toMoney(order.amount_paid);
    const newRefunded = round2(already + amount);
    if (newRefunded > paid + 0.005) {
      throw new BadRequestException(
        `Refund exceeds what was paid (${moneyStr(already)} + ${moneyStr(amount)} > ${moneyStr(paid)})`,
      );
    }
    const fullyRefunded = newRefunded >= paid - 0.005;
    const status =
      fullyRefunded && order.status !== OrderStatusEnum.CANCELLED
        ? OrderStatusEnum.REFUNDED
        : order.status;

    await order.update({ amount_refunded: moneyStr(newRefunded), status }, { transaction: t });
    await this.logStatusHistory(
      orderId,
      status,
      `Refund of ${moneyStr(amount)} completed${note ? `: ${note}` : ''}`,
      'admin',
      actorId,
      t,
    );
    await this.recomputeSessionRefundedAmount(order.checkout_session_id, t);
    await this.ledger.debitRefund(order, refundId, amount, t);
    return order;
  }

  private async recomputeSessionRefundedAmount(
    checkoutSessionId: number,
    t: Transaction,
  ): Promise<void> {
    const orders = await this.orderRepo.findAll({
      where: { checkout_session_id: checkoutSessionId },
      transaction: t,
    });

    const refunded = orders.reduce(
      (sum, o) => sum + toMoney(o.amount_refunded),
      0,
    );
    const total = orders.reduce((sum, o) => sum + toMoney(o.total_amount), 0);

    const session = await this.checkoutSessionRepo.findById(checkoutSessionId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!session) return;

    let payment_status = session.payment_status;
    if (refunded >= total && total > 0) {
      payment_status = PaymentStatusEnum.REFUNDED;
    } else if (refunded > 0) {
      payment_status = PaymentStatusEnum.PARTIALLY_REFUNDED;
    }

    await session.update(
      {
        refunded_amount: moneyStr(refunded),
        payment_status,
        refunded_at:
          refunded > 0
            ? (session.refunded_at ?? new Date())
            : session.refunded_at,
      },
      { transaction: t },
    );
  }

  // ============================================================
  // ORDER LIFECYCLE
  // ============================================================

  async fulfillOrder(orderId: number): Promise<OrderModel> {
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      if (order.fulfillment_mode === 'appointment') {
        throw new BadRequestException('An appointment starts when the customer checks in with their code');
      }
      assertTransition(order.status, OrderStatusEnum.PROCESSING, order.fulfillment_mode);

      await order.update(
        { status: OrderStatusEnum.PROCESSING },
        { transaction: t },
      );

      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.PROCESSING,
        'Order processing started',
        'vendor',
        order.vendor_id,
        t,
      );
    });

    return (await this.orderRepo.findById(orderId))!;
  }

  async shipOrder(
    orderId: number,
    trackingNumber: string,
    carrier: string,
    /** The assigned rider collecting it themselves (RiderService.pickup). */
    riderId?: number,
  ): Promise<OrderModel> {
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      assertTransition(order.status, OrderStatusEnum.OUT_FOR_DELIVERY, order.fulfillment_mode);

      // Payment confirmation already opened a shipment for this order.
      const shipment = await this.shipmentRepo.findOne({
        where: { order_id: orderId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      // A rider on the order collects it themselves (POST rider/deliveries/:id/pickup).
      // Sending it with a courier as well would leave two people delivering it.
      if (shipment?.rider_id && shipment.rider_id !== riderId) {
        throw new ConflictException(
          'A rider is assigned to this order. Remove the rider first, or let them collect it.',
        );
      }

      await order.update(
        { status: OrderStatusEnum.OUT_FOR_DELIVERY, shipped_at: new Date() },
        { transaction: t },
      );
      if (shipment) {
        await shipment.update(
          {
            carrier,
            tracking_number: trackingNumber,
            status: 'out_for_delivery',
          } as any,
          { transaction: t },
        );
      } else {
        await this.shipmentRepo.createWithTransaction(
          {
            order_id: orderId,
            carrier,
            tracking_number: trackingNumber,
            status: 'out_for_delivery',
          } as any,
          t,
        );
      }

      await this.orderItemRepo.updateByOrderId(
        orderId,
        { status: OrderItemStatusEnum.SHIPPED },
        t,
      );

      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.OUT_FOR_DELIVERY,
        `Shipped via ${carrier}. Tracking: ${trackingNumber}`,
        'vendor',
        order.vendor_id,
        t,
      );
      const code = await this.issueHandoverCode(order, t);
      await this.notify.toCustomer(
        order,
        'order.shipped',
        { carrier, tracking_number: trackingNumber, code, __secret: ['code'] },
        t,
      );
    });

    return (await this.orderRepo.findById(orderId))!;
  }

  async deliverOrder(orderId: number, actor: HandoverActor): Promise<OrderModel> {
    if (actor.by === 'vendor' || actor.by === 'rider') {
      await this.checkHandoverCode(orderId, actor.code, OrderStatusEnum.OUT_FOR_DELIVERY);
    }
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      assertTransition(order.status, OrderStatusEnum.DELIVERED, order.fulfillment_mode);

      await order.update(
        { status: OrderStatusEnum.DELIVERED, delivered_at: new Date() },
        { transaction: t },
      );
      // The vendor's share is owed from now (paid out after the hold period).
      await this.ledger.creditSale(order, t);

      await this.orderItemRepo.updateByOrderId(
        orderId,
        { status: OrderItemStatusEnum.DELIVERED },
        t,
      );

      await this.shipmentRepo.updateByOrderId(
        orderId,
        { status: 'delivered', actual_delivery: new Date() } as any,
        t,
      );

      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.DELIVERED,
        handoverNote('Delivered', actor),
        actor.by,
        actor.actorId,
        t,
      );
      await order.update({ handover_code_hash: null }, { transaction: t });
      await this.notify.toCustomer(order, 'order.delivered', {}, t);
    });

    return (await this.orderRepo.findById(orderId))!;
  }

  async completeOrder(orderId: number, actor: HandoverActor): Promise<OrderModel> {
    const current = await this.orderRepo.findById(orderId);
    if (!current) throw new NotFoundException(`Order ${orderId} not found`);
    if (current.fulfillment_mode === 'appointment') {
      throw new BadRequestException('Appointments are completed from the booking (check-in, complete or no-show)');
    }
    // Collecting a pickup order is the handover; completing a delivered one is not.
    if (
      current.status === OrderStatusEnum.READY_FOR_PICKUP &&
      (actor.by === 'vendor' || actor.by === 'rider')
    ) {
      await this.checkHandoverCode(orderId, actor.code, OrderStatusEnum.READY_FOR_PICKUP);
    }
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      assertTransition(order.status, OrderStatusEnum.COMPLETED, order.fulfillment_mode);

      await order.update(
        { status: OrderStatusEnum.COMPLETED, completed_at: new Date() },
        { transaction: t },
      );
      // Pickup orders complete without a delivery step; idempotent otherwise.
      await this.ledger.creditSale(order, t);

      await this.orderItemRepo.updateByOrderId(
        orderId,
        { status: OrderItemStatusEnum.COMPLETED },
        t,
      );

      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.COMPLETED,
        handoverNote('Completed', actor),
        actor.by,
        actor.actorId,
        t,
      );
      await order.update({ handover_code_hash: null }, { transaction: t });
    });

    return (await this.orderRepo.findById(orderId))!;
  }

  /**
   * Cancel one order.
   *
   * - Unpaid: an order is part of a checkout the customer pays for in one
   *   go, so the customer cancels the whole checkout; vendors cannot (the
   *   checkout expires if unpaid).
   * - Paid and not yet shipped: stock goes back, service bookings are
   *   cancelled, and a pending refund for what was paid is recorded for
   *   the refund flow to pay out.
   * - Shipped or later: not cancellable (that is a return).
   */
  async cancelOrder(
    orderId: number,
    reason?: string,
    actorType: string = 'system',
    actorId: number | null = null,
  ): Promise<OrderModel> {
    const current = await this.orderRepo.findById(orderId);
    if (!current) throw new NotFoundException(`Order ${orderId} not found`);
    if (current.status === OrderStatusEnum.CANCELLED) return current;
    if (actorType === 'customer' && !this.isCustomerCancellable(current.status)) {
      throw new BadRequestException(
        `Order ${orderId} can no longer be cancelled directly (status: ${current.status}); request a cancellation instead`,
      );
    }

    if (current.status === OrderStatusEnum.PENDING_PAYMENT) {
      if (actorType === 'vendor') {
        throw new BadRequestException(
          'Unpaid orders cannot be cancelled by the vendor; they expire if not paid',
        );
      }
      await this.cancelCheckoutSession(current.checkout_session_id, reason);
      return (await this.orderRepo.findById(orderId))!;
    }

    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        // Lock only the order row: Postgres rejects FOR UPDATE
        // on the nullable side of the outer joins the includes add.
        lock: { level: t.LOCK.UPDATE, of: OrderModel },
        include: [
          {
            model: OrderItemModel,
            as: 'items',
            include: [
              { model: InventoryReservationModel, as: 'inventory_reservation' },
              { model: ServiceBookingModel, as: 'service_booking' },
            ],
          },
        ],
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      if (order.status === OrderStatusEnum.CANCELLED) return;
      assertTransition(order.status, OrderStatusEnum.CANCELLED, order.fulfillment_mode);
      if (actorType === 'customer' && order.fulfillment_mode === 'appointment') {
        await this.assertBeforeCancelCutoff(order, t);
      }

      for (const item of order.items ?? []) {
        if (item.fulfillment_type === FulfillmentTypeEnum.PHYSICAL) {
          if (item.inventory_reservation_id) {
            await this.reservationService.restockReservation(
              item.inventory_reservation_id,
              t,
              stockActor(actorType, actorId),
            );
          }
        } else if (item.fulfillment_type === FulfillmentTypeEnum.SERVICE) {
          await this.cancelServiceBooking(item, t, reason ?? `Cancelled by ${actorType}`);
        }
      }

      await order.update(
        { status: OrderStatusEnum.CANCELLED, cancelled_at: new Date() },
        { transaction: t },
      );
      await this.orderItemRepo.updateByOrderId(
        orderId,
        { status: OrderItemStatusEnum.CANCELLED },
        t,
      );
      await this.shipmentRepo.updateByOrderId(
        orderId,
        { status: 'cancelled' } as any,
        t,
      );

      // What is left to refund: paid, less refunds completed (amount_refunded)
      // and refunds still pending or being sent. The order row is locked, so
      // this and any other refund on the order cannot interleave.
      const inFlight = toMoney(
        await RefundModel.sum('amount', {
          where: { order_id: orderId, status: { [Op.in]: ['pending', 'processing'] } },
          transaction: t,
        }),
      );
      const refundDue = Math.max(
        0,
        round2(toMoney(order.amount_paid) - toMoney(order.amount_refunded) - inFlight),
      );
      if (refundDue > 0) {
        // Vendor lock, after the order's (see PayoutService.approve): a payout
        // approval can't miss this refund.
        await lockVendorForRefund(order.vendor_id, t);
        await RefundModel.create(
          {
            order_id: orderId,
            amount: moneyStr(refundDue),
            reason: 'order_cancelled',
            notes: reason ?? null,
            status: 'pending',
            metadata: { actor_type: actorType, actor_id: actorId },
          } as any,
          { transaction: t },
        );
      }

      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.CANCELLED,
        (reason ?? 'Order cancelled') +
          (refundDue > 0 ? ` (refund of ${moneyStr(refundDue)} pending)` : ''),
        actorType,
        actorId,
        t,
      );
      await this.notify.toCustomer(order, 'order.cancelled', { reason: reason ?? null, refund_due: refundDue }, t);
    });

    return (await this.orderRepo.findById(orderId))!;
  }

  /**
   * Cancel an unpaid checkout and every order in it, releasing held stock.
   */
  async cancelCheckoutSession(
    checkoutSessionId: number,
    reason?: string,
  ): Promise<void> {
    await this.closeUnpaidCheckout(
      checkoutSessionId,
      PaymentStatusEnum.CANCELLED,
      reason ?? 'Checkout cancelled by customer',
    );
  }

  /**
   * Expire an unpaid checkout whose payment window (plus grace for
   * payments already in flight) has passed. Returns false when it was
   * paid, closed or extended meanwhile.
   */
  async expireCheckout(checkoutSessionId: number): Promise<boolean> {
    return this.closeUnpaidCheckout(
      checkoutSessionId,
      PaymentStatusEnum.EXPIRED,
      'Checkout expired before payment',
      new Date(Date.now() - CHECKOUT_PAYMENT_GRACE_MS),
    );
  }

  /** Open checkouts whose payment window and grace have passed. */
  async findExpiredOpenCheckouts(limit = 50): Promise<CheckoutSessionModel[]> {
    return this.checkoutSessionRepo.findAll({
      where: {
        payment_status: [PaymentStatusEnum.PENDING, PaymentStatusEnum.PROCESSING],
        expires_at: { [Op.lt]: new Date(Date.now() - CHECKOUT_PAYMENT_GRACE_MS) },
      },
      order: [['expires_at', 'ASC']],
      limit,
    } as any);
  }

  /**
   * Close an unpaid checkout (cancelled or expired) and its orders,
   * releasing held stock and bookings. The session is locked like payment
   * confirmation locks it, so a payment and a close cannot both win; a
   * payment that lands afterwards is flagged for review
   * (CheckoutPaymentService: paid_after_close).
   *
   * With expiredBefore, the checkout is only closed if it expired before
   * that time (re-checked under the lock).
   */
  private async closeUnpaidCheckout(
    checkoutSessionId: number,
    outcome: PaymentStatusEnum.CANCELLED | PaymentStatusEnum.EXPIRED,
    reason: string,
    expiredBefore?: Date,
  ): Promise<boolean> {
    return this.sequelize.transaction(async (t) => {
      const session = await this.checkoutSessionRepo.findById(checkoutSessionId, {
        // Lock only the checkoutsession row: Postgres rejects FOR UPDATE
        // on the nullable side of the outer joins the includes add.
        lock: { level: t.LOCK.UPDATE, of: CheckoutSessionModel },
        transaction: t,
        include: [
          {
            model: OrderModel,
            as: 'orders',
            include: [
              {
                model: OrderItemModel,
                as: 'items',
                include: [
                  { model: InventoryReservationModel, as: 'inventory_reservation' },
                  { model: ServiceBookingModel, as: 'service_booking' },
                ],
              },
            ],
          },
        ],
      });
      if (!session) throw new NotFoundException('Checkout session not found');
      if (session.payment_status === outcome) return false;
      const open =
        session.payment_status === PaymentStatusEnum.PENDING ||
        session.payment_status === PaymentStatusEnum.PROCESSING;
      if (!open) {
        if (expiredBefore) return false;
        throw new BadRequestException(
          `Cannot cancel a checkout that is ${session.payment_status}`,
        );
      }
      if (
        expiredBefore &&
        !(session.expires_at && session.expires_at < expiredBefore)
      ) {
        return false;
      }

      const now = new Date();
      const customer = outcome === PaymentStatusEnum.CANCELLED;
      await session.update(
        {
          payment_status: outcome,
          cancelled_at: customer ? now : session.cancelled_at,
          failure_message: reason,
        },
        { transaction: t },
      );

      for (const order of session.orders ?? []) {
        await this.releaseOrderHolds(
          order,
          t,
          outcome === PaymentStatusEnum.EXPIRED ? 'checkout_expired' : 'checkout_cancelled',
          customer ? customerActor(session.customer_id) : SYSTEM_ACTOR,
        );
        await order.update(
          { status: OrderStatusEnum.CANCELLED, cancelled_at: now },
          { transaction: t },
        );
        await this.orderItemRepo.updateByOrderId(
          order.id,
          { status: OrderItemStatusEnum.CANCELLED },
          t,
        );
        await this.logStatusHistory(
          order.id,
          OrderStatusEnum.CANCELLED,
          reason,
          customer ? 'customer' : 'system',
          customer ? session.customer_id : null,
          t,
        );
      }
      return true;
    });
  }

  /** Release the stock and bookings an unpaid order was holding. */
  private async releaseOrderHolds(
    order: OrderModel,
    t: Transaction,
    reason: string,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<void> {
    for (const item of order.items ?? []) {
      if (
        item.fulfillment_type === FulfillmentTypeEnum.PHYSICAL ||
        item.fulfillment_type === FulfillmentTypeEnum.DIGITAL
      ) {
        if (item.inventory_reservation_id) {
          await this.reservationService.releaseReservation(
            item.inventory_reservation_id,
            t,
            reason,
            actor,
          );
        }
      } else if (item.fulfillment_type === FulfillmentTypeEnum.SERVICE) {
        await this.cancelServiceBooking(item, t);
      }
    }
  }

  async requestOrderCancellation(
    orderId: number,
    customerId: number,
    reason: string,
  ): Promise<{ message: string; request_id: string }> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);

    const session = await this.checkoutSessionRepo.findById(
      order.checkout_session_id,
    );
    if (!session || session.customer_id !== customerId) {
      throw new ForbiddenException('Order does not belong to this customer');
    }

    if (!this.isCustomerCancellable(order.status)) {
      throw new BadRequestException(
        `Order ${orderId} cannot be cancelled (status: ${order.status})`,
      );
    }

    const requestId = `CANCEL-${orderId}-${Date.now()}`;
    const metadata = {
      ...(order.metadata ?? {}),
      cancellation_request: {
        request_id: requestId,
        requested_at: new Date(),
        reason,
        status: 'pending',
        requested_by: customerId,
      },
    };

    await order.update({ metadata });
    return {
      message: 'Cancellation request submitted successfully',
      request_id: requestId,
    };
  }

  // ============================================================
  // ORDER ITEM FULFILLMENT
  // ============================================================

  async fulfillOrderItem(
    itemId: number,
    quantity?: number,
  ): Promise<OrderItemModel> {
    await this.sequelize.transaction(async (t) => {
      const found = await this.orderItemRepo.findById(itemId, { transaction: t });
      if (!found) throw new NotFoundException(`Item ${itemId} not found`);
      // Order first, then item: the same order as cancelling takes its locks.
      const order = await this.orderRepo.findById(found.order_id, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${found.order_id} not found`);
      const item = (await this.orderItemRepo.findById(itemId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      }))!;
      // Only goods that are paid for and still with the store are packed.
      if (order.fulfillment_mode !== 'delivery' && order.fulfillment_mode !== 'pickup') {
        throw new BadRequestException(
          order.fulfillment_mode === 'appointment'
            ? 'An appointment starts when the customer checks in with their code'
            : 'Digital orders are delivered as downloads when paid',
        );
      }
      if (
        order.status !== OrderStatusEnum.CONFIRMED &&
        order.status !== OrderStatusEnum.PROCESSING
      ) {
        throw new BadRequestException(
          `Items can only be fulfilled on a paid order that has not left the store (status: ${order.status})`,
        );
      }
      if (
        item.status === OrderItemStatusEnum.CANCELLED ||
        item.status === OrderItemStatusEnum.REFUNDED
      ) {
        throw new BadRequestException(`This item is ${item.status}`);
      }

      const qty = quantity ?? item.remaining_quantity;
      if (qty <= 0) throw new BadRequestException('Invalid quantity');
      if (qty > item.remaining_quantity) {
        throw new BadRequestException(
          `Cannot fulfill ${qty}, only ${item.remaining_quantity} remaining`,
        );
      }

      const newFulfilled = item.fulfilled_quantity + qty;
      const newStatus =
        newFulfilled >= item.quantity
          ? OrderItemStatusEnum.FULFILLED
          : OrderItemStatusEnum.PARTIALLY_FULFILLED;

      await item.update(
        { fulfilled_quantity: newFulfilled, status: newStatus },
        { transaction: t },
      );

      await this.checkOrderFulfillmentStatus(order, t);
    });

    return (await this.orderItemRepo.findById(itemId))!;
  }

  // ============================================================
  // RETRIEVAL
  // ============================================================

  async findCheckoutSessionById(
    sessionId: number,
  ): Promise<CheckoutSessionModel> {
    const session = await this.checkoutSessionRepo.findById(sessionId, {
      include: [
        {
          model: OrderModel,
          as: 'orders',
          include: [
            {
              model: OrderItemModel,
              as: 'items',
              include: [{ model: ProductVariantModel, as: 'variant' }],
            },
            { model: VendorModel, as: 'vendor' },
            { model: StoreModel, as: 'store' },
          ],
        },
        { model: CustomerModel, as: 'customer' },
      ],
    });
    if (!session) throw new NotFoundException('Checkout session not found');
    return session;
  }

  async findOrderById(orderId: number): Promise<OrderModel> {
    const order = await this.orderRepo.findById(orderId, {
      include: [
        {
          model: OrderItemModel,
          as: 'items',
          include: [{ model: ProductVariantModel, as: 'variant' }],
        },
        { model: VendorModel, as: 'vendor' },
        { model: StoreModel, as: 'store' },
        // { model: OrderStatusHistoryModel, as: 'status_history' },
        // { model: ShipmentModel, as: 'shipments' },
      ],
    });
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);
    return order;
  }

  async findOrdersByCustomer(
    customerId: number,
    status?: OrderStatusEnum,
    page = 1,
    limit = 20,
    search?: string,
  ): Promise<{ rows: OrderModel[]; count: number }> {
    const sessionIds = await this.getCustomerSessionIds(customerId);
    if (!sessionIds.length) return { rows: [], count: 0 };

    const where: WhereOptions = {
      checkout_session_id: { [Op.in]: sessionIds },
      ...clientVendorWhere(),
    };
    if (status) (where as any).status = status;
    const text = search?.trim();
    if (text) {
      // Order reference, or the name of any item (product or option) as bought
      const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const pattern = this.sequelize.escape(like);
      (where as any)[Op.and] = [
        {
          [Op.or]: [
            { order_reference: { [Op.iLike]: like } },
            {
              id: {
                [Op.in]: literal(
                  `(SELECT oi.order_id FROM order_items oi WHERE ` +
                    `oi.product_variant_snapshot->'product'->>'name' ILIKE ${pattern} OR ` +
                    `oi.product_variant_snapshot->>'product_name' ILIKE ${pattern} OR ` +
                    `oi.product_variant_snapshot->>'variant_name' ILIKE ${pattern})`,
                ),
              },
            },
          ],
        },
      ];
    }

    return this.orderRepo.findAndCountAll({
      where,
      order: [['created_at', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      // distinct: true,
      include: [
        {
          model: OrderItemModel,
          as: 'items',
          include: [
            { model: ProductVariantModel, as: 'variant' },
            { model: ServiceBookingModel, as: 'service_booking', attributes: BOOKING_VIEW },
          ],
        },
        { model: StoreModel, as: 'store' },
      ],
    });
  }

  async getOrderTracking(customerId: number, orderId: number): Promise<any> {
    const order = await this.orderRepo.findById(orderId, {
      include: [
        { model: OrderItemModel, as: 'items' },
        {
          model: ShipmentModel,
          as: 'shipments',
          include: [
            { model: ShipmentEventModel, as: 'events' },
            { model: RiderModel, attributes: ['id', 'name'] },
          ],
        },
        { model: CheckoutSessionModel, as: 'checkout_session' },
      ],
    });
    this.assertCustomerOrder(order, customerId);
    const history = await OrderStatusHistoryModel.findAll({
      where: { order_id: orderId },
      attributes: ['status', 'created_at'],
      order: [['created_at', 'ASC']],
    });
    return orderTrackingView(order, history.map((h) => h.get({ plain: true }) as any));
  }

  /**
   * The invoice for a paid order. Customers get their own orders' invoices;
   * vendors (vendorId) only theirs. Unpaid orders have none yet.
   */
  async getInvoice(orderId: number, who: { customerId: number } | { vendorId: number }) {
    const order = await this.orderRepo.findById(orderId, {
      include: [
        { model: OrderItemModel, as: 'items' },
        { model: VendorModel, as: 'vendor' },
        {
          model: StoreModel,
          as: 'store',
          include: [
            {
              model: AddressModel,
              include: [
                { model: CityModel, as: 'city', attributes: ['name'] },
                { model: StateModel, as: 'state', attributes: ['name'] },
                { model: CountryModel, as: 'country', attributes: ['name'] },
              ],
            },
          ],
        },
        { model: CheckoutSessionModel, as: 'checkout_session' },
      ],
    });
    if ('customerId' in who) this.assertCustomerOrder(order, who.customerId);
    else if (!order || order.vendor_id !== who.vendorId) throw new NotFoundException('Order not found');

    const invoice = orderInvoice(order);
    if (!invoice) throw new ConflictException('The invoice is available once the order is paid.');
    return invoice;
  }

  /** Another customer's order is "not found", so ids can't be probed. */
  private assertCustomerOrder(order: OrderModel | null, customerId: number): asserts order is OrderModel {
    const scope = clientVendorScope();
    if (
      !order ||
      order.checkout_session?.customer_id !== customerId ||
      (scope !== undefined && order.vendor_id !== scope)
    ) {
      throw new NotFoundException('Order not found');
    }
  }

  async findOneByCustomerId(
    customerId: number,
    orderId: number,
  ): Promise<OrderModel> {
    const order = await this.orderRepo.findOneByCustomerId(customerId, orderId);
    // Through a vendor's API client, other vendors' orders don't exist.
    const scope = clientVendorScope();
    if (order && scope !== undefined && order.vendor_id !== scope) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }

  async getOrderItemsByOrderId(orderId: number): Promise<OrderItemModel[]> {
    return this.orderItemRepo.findAll({ where: { order_id: orderId } });
  }

  async getOrderItem(itemId: number): Promise<OrderItemModel> {
    return (await this.orderItemRepo.findById(itemId))!;
  }

  // ============================================================
  // SHIPMENT EVENTS
  // ============================================================

  async addShipmentEvent(
    shipmentId: number,
    event: {
      status: string;
      location: string;
      description: string;
      raw_payload?: any;
    },
  ): Promise<ShipmentEventModel> {
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException('Shipment not found');

    return this.shipmentEventRepo.create({
      shipment_id: shipmentId,
      status: event.status,
      location: event.location,
      description: event.description,
      raw_payload: event.raw_payload ?? {},
    } as any);
  }

  // ============================================================
  // STATISTICS
  // ============================================================

  async getCustomerOrderSummary(customerId: number) {
    const sessionIds = await this.getCustomerSessionIds(customerId);
    if (!sessionIds.length) {
      return {
        total_orders: 0,
        pending_payment: 0,
        confirmed: 0,
        processing: 0,
        out_for_delivery: 0,
        delivered: 0,
        completed: 0,
        cancelled: 0,
        total_spent: 0,
        average_order_value: 0,
        last_order_date: null as Date | null,
      };
    }

    const orders = await this.orderRepo.findAll({
      where: { checkout_session_id: { [Op.in]: sessionIds }, ...clientVendorWhere() },
    });

    const summary = {
      total_orders: orders.length,
      pending_payment: 0,
      confirmed: 0,
      processing: 0,
      out_for_delivery: 0,
      delivered: 0,
      completed: 0,
      cancelled: 0,
      total_spent: 0,
      average_order_value: 0,
      last_order_date: null as Date | null,
    };

    for (const order of orders) {
      switch (order.status) {
        case OrderStatusEnum.PENDING_PAYMENT: summary.pending_payment++; break;
        case OrderStatusEnum.CONFIRMED: summary.confirmed++; break;
        case OrderStatusEnum.PROCESSING: summary.processing++; break;
        case OrderStatusEnum.OUT_FOR_DELIVERY: summary.out_for_delivery++; break;
        case OrderStatusEnum.DELIVERED: summary.delivered++; break;
        case OrderStatusEnum.COMPLETED: summary.completed++; break;
        case OrderStatusEnum.CANCELLED: summary.cancelled++; break;
        default: break;
      }

      summary.total_spent += toMoney(order.total_amount);
      if (!summary.last_order_date || order.created_at > summary.last_order_date) {
        summary.last_order_date = order.created_at;
      }
    }

    summary.average_order_value =
      summary.total_orders > 0 ? summary.total_spent / summary.total_orders : 0;

    return summary;
  }

  // ============================================================
  // SEARCH
  // ============================================================

  async searchCustomerOrders(
    customerId: number,
    criteria: { status?: OrderStatusEnum; orderReference?: string },
  ): Promise<OrderModel[]> {
    const sessionIds = await this.getCustomerSessionIds(customerId);
    if (!sessionIds.length) return [];

    const where: WhereOptions = {
      checkout_session_id: { [Op.in]: sessionIds },
      ...clientVendorWhere(),
    };
    if (criteria.status) (where as any).status = criteria.status;
    if (criteria.orderReference)
      (where as any).order_reference = criteria.orderReference;

    return this.orderRepo.findAll({
      where,
      include: [
        {
          model: OrderItemModel,
          as: 'items',
          include: [{ model: ProductVariantModel, as: 'variant' }],
        },
        { model: StoreModel, as: 'store' },
      ],
      order: [['created_at', 'DESC']],
    });
  }

  /**
   * Vendor status change. Each status goes through the method that does its
   * side effects (stock, shipment, history) and checks the transition;
   * payment and refund statuses cannot be set here.
   */
  async updateOrderStatus(
    orderId: number,
    status: OrderStatusEnum,
    vendorId: number | null = null,
  ): Promise<OrderModel> {
    switch (status) {
      case OrderStatusEnum.PROCESSING:
        return this.fulfillOrder(orderId);
      case OrderStatusEnum.READY_FOR_PICKUP:
        return this.markReadyForPickup(orderId);
      case OrderStatusEnum.DELIVERED:
      case OrderStatusEnum.COMPLETED:
        throw new BadRequestException(
          "Use the deliver or complete endpoint with the customer's handover code",
        );
      case OrderStatusEnum.CANCELLED:
        return this.cancelOrder(orderId, undefined, 'vendor', vendorId);
      case OrderStatusEnum.OUT_FOR_DELIVERY:
        throw new BadRequestException(
          'Use the ship endpoint, with carrier and tracking number, to send an order out',
        );
      default:
        throw new BadRequestException(
          `Status ${status} is set by the payment or refund flow`,
        );
    }
  }

  // ============================================================
  // HANDOVER CODES
  // ============================================================

  /** A new 6-digit code for the order; any earlier one stops working. */
  async issueHandoverCode(order: OrderModel, t: Transaction): Promise<string> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await order.update(
      {
        handover_code_hash: handoverHash(order.id, code),
        handover_code_attempts: 0,
        handover_code_sent_at: new Date(),
      },
      { transaction: t },
    );
    return code;
  }

  /**
   * Check a handover code in its own transaction, so a wrong guess still
   * counts. Throws unless the code is right and the order is in `status`.
   */
  async checkHandoverCode(orderId: number, code: string, status: OrderStatusEnum): Promise<void> {
    const outcome = await this.sequelize.transaction(async (t) => {
      const order = await OrderModel.findByPk(orderId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order) return 'missing';
      if (order.status !== status) return 'status';
      if (!order.handover_code_hash) return 'none';
      if (order.handover_code_attempts >= HANDOVER_MAX_ATTEMPTS) return 'locked';
      const given = Buffer.from(handoverHash(orderId, String(code ?? '').trim()));
      const expected = Buffer.from(order.handover_code_hash);
      if (given.length === expected.length && timingSafeEqual(given, expected)) return 'ok';
      await order.update({ handover_code_attempts: order.handover_code_attempts + 1 }, { transaction: t });
      return order.handover_code_attempts >= HANDOVER_MAX_ATTEMPTS ? 'locked' : 'wrong';
    });
    switch (outcome) {
      case 'ok':
        return;
      case 'missing':
        throw new NotFoundException(`Order ${orderId} not found`);
      case 'status':
        throw new BadRequestException(`Order ${orderId} is not ${status.replace(/_/g, ' ')}`);
      case 'none':
        throw new BadRequestException('No handover code has been sent for this order');
      case 'locked':
        throw new ForbiddenException('Too many wrong codes. Ask the customer to resend the code from their account.');
      default:
        throw new BadRequestException('Wrong handover code');
    }
  }

  // ============================================================
  // APPOINTMENTS
  // ============================================================

  /** The booking behind an appointment order (one per order). */
  async appointmentBooking(
    order: OrderModel,
    t?: Transaction,
  ): Promise<{ item: OrderItemModel; booking: ServiceBookingModel } | null> {
    const item =
      (order.items ?? []).find((i) => i.service_booking_id) ??
      (await OrderItemModel.findOne({
        where: { order_id: order.id, service_booking_id: { [Op.ne]: null } },
        transaction: t,
      }));
    if (!item?.service_booking_id) return null;
    const booking = await ServiceBookingModel.findByPk(item.service_booking_id, {
      transaction: t,
      lock: t ? t.LOCK.UPDATE : undefined,
    });
    return booking ? { item, booking } : null;
  }

  /** Email the customer their booking and the code they give on arrival. */
  private async sendAppointmentCode(order: OrderModel, t: Transaction): Promise<void> {
    const found = await this.appointmentBooking(order, t);
    if (!found) return;
    const code = await this.issueHandoverCode(order, t);
    await this.notify.toCustomer(
      order,
      'booking.confirmed',
      {
        code,
        service: orderItemName(found.item.product_variant_snapshot, 'Your booking'),
        date: String(found.booking.booking_date),
        start_time: toClock(toMinutes(String(found.booking.start_time))),
        end_time: toClock(toMinutes(String(found.booking.end_time))),
        __secret: ['code'],
      },
      t,
    );
  }

  /** The customer arrived and gave their code: the appointment starts. */
  async checkInAppointment(orderId: number, code: string, actorId: number | null): Promise<OrderModel> {
    const current = await this.orderRepo.findById(orderId);
    if (!current) throw new NotFoundException(`Order ${orderId} not found`);
    if (current.fulfillment_mode !== 'appointment') throw new BadRequestException('This order is not an appointment');
    await this.checkHandoverCode(orderId, code, OrderStatusEnum.CONFIRMED);
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      assertTransition(order.status, OrderStatusEnum.PROCESSING, order.fulfillment_mode);
      const found = await this.appointmentBooking(order, t);
      await order.update({ status: OrderStatusEnum.PROCESSING, handover_code_hash: null }, { transaction: t });
      if (found) {
        await found.booking.update(
          { status: BookingStatusEnum.IN_PROGRESS, checked_in_at: new Date() },
          { transaction: t },
        );
      }
      await this.logStatusHistory(orderId, OrderStatusEnum.PROCESSING, 'Checked in with the handover code', 'vendor', actorId, t);
    });
    return (await this.orderRepo.findById(orderId))!;
  }

  /**
   * End an appointment: done after check-in, or a no-show (nobody checked
   * in). Either way the order completes and the vendor is paid.
   */
  async finishAppointment(
    orderId: number,
    outcome: 'completed' | 'no_show',
    actorType: string,
    actorId: number | null,
  ): Promise<OrderModel> {
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      if (order.fulfillment_mode !== 'appointment') throw new BadRequestException('This order is not an appointment');
      const from = outcome === 'completed' ? OrderStatusEnum.PROCESSING : OrderStatusEnum.CONFIRMED;
      if (order.status !== from) {
        throw new BadRequestException(
          outcome === 'completed'
            ? 'Check the customer in with their code before completing'
            : 'Only a confirmed booking nobody checked in for can be marked as a no-show',
        );
      }
      assertTransition(order.status, OrderStatusEnum.COMPLETED, order.fulfillment_mode);
      const found = await this.appointmentBooking(order, t);

      await order.update(
        { status: OrderStatusEnum.COMPLETED, completed_at: new Date(), handover_code_hash: null },
        { transaction: t },
      );
      await this.ledger.creditSale(order, t);
      await this.orderItemRepo.updateByOrderId(orderId, { status: OrderItemStatusEnum.COMPLETED }, t);
      if (found) {
        await found.booking.update(
          { status: outcome === 'completed' ? BookingStatusEnum.COMPLETED : BookingStatusEnum.NO_SHOW },
          { transaction: t },
        );
      }
      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.COMPLETED,
        outcome === 'completed' ? 'Appointment completed' : 'Customer did not turn up (no-show)',
        actorType,
        actorId,
        t,
      );
    });
    return (await this.orderRepo.findById(orderId))!;
  }

  /** Customer: email a new handover code (at most once a minute). */
  async resendHandoverCode(orderId: number, customerId: number): Promise<{ sent: true }> {
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!order || order.customer_id !== customerId) throw new NotFoundException('Order not found');
      const awaitingArrival =
        order.fulfillment_mode === 'appointment' && order.status === OrderStatusEnum.CONFIRMED;
      if (!awaitingArrival && !HANDOVER_STATUSES.includes(order.status as OrderStatusEnum)) {
        throw new BadRequestException('This order is not waiting to be handed over');
      }
      const last = order.handover_code_sent_at ? new Date(order.handover_code_sent_at).getTime() : 0;
      if (Date.now() - last < HANDOVER_RESEND_SECONDS * 1000) {
        throw new BadRequestException('A code was just sent; try again in a minute');
      }
      const code = await this.issueHandoverCode(order, t);
      await this.notify.toCustomer(
        order,
        'order.handover_code',
        { code, status: order.status, __secret: ['code'] },
        t,
        `:${order.handover_code_hash!.slice(0, 12)}`,
      );
    });
    return { sent: true };
  }

  /** Customer: "I have it" — delivered, or collected for pickup orders. */
  async confirmReceived(orderId: number, customerId: number): Promise<OrderModel> {
    const order = await this.orderRepo.findById(orderId);
    if (!order || order.customer_id !== customerId) throw new NotFoundException('Order not found');
    const actor: HandoverActor = { by: 'customer', actorId: customerId };
    if (order.status === OrderStatusEnum.OUT_FOR_DELIVERY) return this.deliverOrder(orderId, actor);
    if (order.status === OrderStatusEnum.READY_FOR_PICKUP) return this.completeOrder(orderId, actor);
    throw new BadRequestException('This order is not out for delivery or ready for pickup');
  }

  /** Orders out for delivery longer than `days`, for the auto-confirm sweep. */
  findUnconfirmedDeliveries(days: number, limit = 100) {
    return OrderModel.findAll({
      attributes: ['id'],
      where: {
        status: OrderStatusEnum.OUT_FOR_DELIVERY,
        shipped_at: { [Op.lt]: new Date(Date.now() - days * 86_400_000) },
      },
      order: [['shipped_at', 'ASC']],
      limit,
    });
  }

  async markReadyForPickup(orderId: number): Promise<OrderModel> {
    await this.sequelize.transaction(async (t) => {
      const order = await this.orderRepo.findById(orderId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!order) throw new NotFoundException(`Order ${orderId} not found`);
      // "Ready for pickup" means the customer collects it. A delivery order
      // would be stranded there (no rider, no way out for delivery).
      if (order.fulfillment_mode === 'delivery') {
        throw new BadRequestException('This order is delivered: mark it packed for the rider instead');
      }
      assertTransition(order.status, OrderStatusEnum.READY_FOR_PICKUP, order.fulfillment_mode);
      await order.update(
        { status: OrderStatusEnum.READY_FOR_PICKUP },
        { transaction: t },
      );
      await this.logStatusHistory(
        orderId,
        OrderStatusEnum.READY_FOR_PICKUP,
        'Ready for pickup',
        'vendor',
        order.vendor_id,
        t,
      );
      const code = await this.issueHandoverCode(order, t);
      await this.notify.toCustomer(order, 'order.ready_for_pickup', { code, __secret: ['code'] }, t);
    });
    return (await this.orderRepo.findById(orderId))!;
  }

  // ============================================================
  // PRIVATE — ORDER CREATION
  // ============================================================

  /** Who to contact about an order: the customer's account, else the address. */
  private async customerContact(
    customerId: number,
    address: AddressSnapshot | null,
    t: Transaction,
  ): Promise<{ name: string; email: string; phone: string }> {
    const customer = await CustomerModel.findByPk(customerId, {
      attributes: ['id', 'user_id'],
      include: [{ model: UserModel, attributes: ['email', 'first_name', 'last_name', 'phone_number', 'username'] }],
      transaction: t,
    });
    const user = customer?.user;
    const a = address as any;
    const accountName = [user?.first_name, user?.last_name].filter(Boolean).join(' ');
    return {
      name: accountName || a?.name || user?.username || 'Customer',
      email: user?.email ?? a?.email ?? '',
      phone: a?.phone ?? user?.phone_number ?? '',
    };
  }

  private async createFulfillmentOrder(
    checkoutSessionId: number,
    customerId: number,
    group: { vendorId: number; storeId: number; items: any[] },
    shippingAddress: AddressSnapshot | null,
    billingAddress: AddressSnapshot | null,
    t: Transaction,
  ): Promise<OrderModel> {
    const { vendor, store, orderItemPayloads, charges, commissionRate, fulfillmentMode } =
      await this.priceGroup(group, t);
    const { vendorId, storeId } = group;
    const buyer = await this.customerContact(customerId, shippingAddress, t);

    const order = await this.orderRepo.createWithTransaction(
      {
        checkout_session_id: checkoutSessionId,
        customer_id: customerId,
        vendor_id: vendorId,
        store_id: storeId,
        order_reference: this.generateOrderReference(),
        status: OrderStatusEnum.PENDING_PAYMENT,
        subtotal: koboStr(charges.subtotal),
        tax_amount: koboStr(charges.tax),
        shipping_amount: koboStr(charges.shipping),
        handling_fee: '0.00',
        discount_amount: '0.00',
        platform_fee: koboStr(charges.platformFee),
        commission_rate: String(commissionRate),
        vat_rate: String(charges.vatRate),
        platform_fee_bearer: charges.platformFeeBearer,
        customer_fee_amount: koboStr(charges.customerFee),
        service_charge_amount: koboStr(charges.serviceCharge),
        service_charge_bearer: charges.serviceChargeBearer,
        vendor_earnings: koboStr(charges.vendorEarnings),
        total_amount: koboStr(charges.total),
        amount_paid: '0.00',
        amount_refunded: '0.00',
        currency: CURRENCY,
        customer_snapshot: { id: customerId, ...buyer },
        store_snapshot: {
          id: store.id,
          name: store.name ?? 'Store',
          vendor_name: vendor.business_name ?? 'Vendor',
          vendor_id: vendor.id,
        },
        shipping_address_snapshot: shippingAddress,
        billing_address_snapshot: billingAddress,
        fulfillment_mode: fulfillmentMode,
        version: 0,
      } as any,
      t,
    );

    for (const payload of orderItemPayloads) payload.order_id = order.id;
    await this.orderItemRepo.bulkCreateWithTransaction(orderItemPayloads, t);

    return order;
  }

  /**
   * Check that one vendor+store group of lines can be sold, and price it:
   * the single calculation behind both the checkout quote and the order
   * the checkout creates (so the quote is what is charged). Writes nothing.
   */
  private async priceGroup(
    group: { vendorId: number; storeId: number; items: any[] },
    t: Transaction,
  ) {
    const { vendorId, storeId, items } = group;

    const [vendor, store] = await Promise.all([
      this.vendorRepo.findById(vendorId, { transaction: t }),
      this.storeRepo.findById(storeId, { transaction: t }),
    ]);
    if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
    if (vendor.status !== SELLING_VENDOR_STATUS) {
      throw new BadRequestException(
        `${vendor.business_name ?? 'This vendor'} is not accepting orders`,
      );
    }
    const scope = clientVendorScope();
    if (scope !== undefined && vendorId !== scope) {
      throw new BadRequestException(
        `${vendor.business_name ?? 'This vendor'}'s products can't be bought through this storefront`,
      );
    }
    if (!store) throw new NotFoundException(`Store ${storeId} not found`);
    // Only an open (active) store sells; inactive or suspended ones don't
    // (orders already paid are still fulfilled: this runs at checkout only).
    if (store.status !== SELLING_STORE_STATUS) {
      throw new BadRequestException(`${store.name ?? 'This store'} is not accepting orders`);
    }
    if (store.vendor_id !== vendorId) {
      throw new BadRequestException(
        `Store ${storeId} does not belong to vendor ${vendorId}`,
      );
    }

    const variantIds = items.map((i) => i.variant_id);
    const variants = await this.variantRepo.findAll({
      where: { id: variantIds },
      include: [
        {
          model: ProductModel,
          as: 'product',
          include: [{ association: 'gallery_images' }],
        },
      ],
      transaction: t,
    });
    const variantMap = new Map(variants.map((v) => [v.id, v]));

    let subtotal = 0;
    let totalWeight = 0;
    const orderItemPayloads: any[] = [];
    const fulfillmentTypes = new Set<FulfillmentTypeEnum>();

    for (const item of items) {
      const variant = variantMap.get(item.variant_id);
      if (!variant)
        throw new NotFoundException(`Variant ${item.variant_id} not found`);
      const product = (variant as any).product as ProductModel | undefined;
      if (
        !product ||
        product.status !== ProductStatusEnum.PUBLISHED ||
        !product.is_active ||
        product.removed_at
      ) {
        throw new BadRequestException(
          `${product?.name ?? `Variant ${variant.id}`} is no longer available`,
        );
      }
      if (variant.store_id !== storeId) {
        throw new BadRequestException(
          `Variant ${variant.id} does not belong to store ${storeId}`,
        );
      }

      const price = Number(variant.price);
      if (!Number.isFinite(price) || price <= 0) {
        throw new BadRequestException(
          `Variant ${variant.id} has no valid price`,
        );
      }

      const weight = Number(variant.weight) || 0;
      const itemTotal = round2(price * item.quantity);
      const fType = this.resolveFulfillmentType(variant);

      fulfillmentTypes.add(fType);
      subtotal += itemTotal;
      totalWeight += weight * item.quantity;

      const primaryImage =
        (variant as any).gallery?.find((m: any) => m.is_primary)?.url ??
        (variant as any).gallery?.[0]?.url ??
        null;

      orderItemPayloads.push({
        order_id: null,
        variant_id: variant.id,
        store_id: storeId,
        product_variant_snapshot: variant,
        attributes_snapshot: variant.metadata ?? {},
        sku_snapshot: variant.sku ?? '',
        image_url_snapshot: primaryImage,
        quantity: item.quantity,
        unit_price: moneyStr(price),
        total_price: moneyStr(itemTotal),
        weight_g_snapshot: weight,
        fulfillment_type: fType,
        status: OrderItemStatusEnum.PENDING,
        inventory_reservation_id: item.inventory_reservation?.id ?? null,
        service_booking_id: item.service_booking?.id ?? null,
      });
    }

    // A digital item with no file would leave the buyer with nothing
    const digitalVariantIds = orderItemPayloads
      .filter((p) => p.fulfillment_type === FulfillmentTypeEnum.DIGITAL)
      .map((p) => p.variant_id as number);
    if (digitalVariantIds.length) {
      const withFiles = new Set(
        (
          await DigitalFileModel.findAll({
            where: { variant_id: digitalVariantIds },
            attributes: ['variant_id'],
            transaction: t,
          })
        ).map((f) => f.variant_id),
      );
      const missing = orderItemPayloads.find(
        (p) => p.fulfillment_type === FulfillmentTypeEnum.DIGITAL && !withFiles.has(p.variant_id),
      );
      if (missing) {
        throw new BadRequestException(
          `${orderItemName(missing.product_variant_snapshot)} can't be bought yet: the store hasn't added its download`,
        );
      }
    }

    const fulfillmentMode = this.resolveFulfillmentMode(fulfillmentTypes);
    // Only physical goods are shipped; digital and service orders pay none.
    const shippingCost =
      fulfillmentMode === 'delivery'
        ? this.calculateShipping(totalWeight, items.length)
        : 0;
    // Platform fee, VAT and service charge rules in force now; the order
    // records what was applied, so later changes never touch it.
    const fees = await loadFeeSettings(t);
    const commissionRate = commissionRateOf(fees, vendor);
    const charges = priceOrder({
      lines: orderItemPayloads.map((p) => ({
        unitPrice: p.unit_price,
        quantity: p.quantity,
        taxable: isTaxable(fees, (p.product_variant_snapshot as any)?.product?.product_type, vendor.category_id),
      })),
      vatRate: fees.vat.rate,
      commissionRate,
      shipping: shippingCost,
      platformFeeBearer: platformFeeBearerFor(fees, vendor),
      serviceCharge: fees.service_charge.enabled ? fees.service_charge : null,
    });
    charges.lines.forEach((line, i) => {
      orderItemPayloads[i].total_price = koboStr(line.totalKobo);
      orderItemPayloads[i].tax_amount = koboStr(line.taxKobo);
    });

    return {
      vendor,
      store,
      orderItemPayloads,
      charges,
      subtotal: koboToNaira(charges.subtotal),
      taxAmount: koboToNaira(charges.tax),
      shippingCost: koboToNaira(charges.shipping),
      platformFee: koboToNaira(charges.platformFee),
      commissionRate,
      total: koboToNaira(charges.total),
      fulfillmentMode,
    };
  }

  // ============================================================
  // PRIVATE — FULFILLMENT ON PAID
  // ============================================================

  private async applyFulfillmentOnPaid(
    item: OrderItemModel,
    t: Transaction,
  ): Promise<void> {
    switch (item.fulfillment_type) {
      case FulfillmentTypeEnum.PHYSICAL:
        if (item.inventory_reservation_id) {
          await this.reservationService.commitReservation(
            item.inventory_reservation_id,
            t,
          );
        }
        return;
      case FulfillmentTypeEnum.SERVICE:
        await this.confirmServiceBooking(item, t);
        return;
      case FulfillmentTypeEnum.DIGITAL:
        // Digital lines hold no stock; a hold from before that (or from a
        // cart line typed physical) is released, not kept forever.
        if (item.inventory_reservation_id) {
          await this.reservationService.releaseReservation(item.inventory_reservation_id, t, 'digital_no_stock');
        }
        await this.createDigitalDelivery(item, t);
        return;
    }
  }

  private async confirmServiceBooking(
    item: OrderItemModel,
    t: Transaction,
  ): Promise<void> {
    if (!item.service_booking_id) return;
    const booking = await this.serviceBookingRepo.findById(
      item.service_booking_id,
      { transaction: t, lock: t.LOCK.UPDATE },
    );
    if (!booking) {
      throw new Error(
        `Order item ${item.id}: service booking ${item.service_booking_id} not found`,
      );
    }
    if (booking.status === BookingStatusEnum.CONFIRMED) return;
    await booking.update(
      { status: BookingStatusEnum.CONFIRMED },
      { transaction: t },
    );
  }

  /** Free a held or confirmed slot. */
  private async cancelServiceBooking(
    item: OrderItemModel,
    t: Transaction,
    reason = 'Order cancelled',
  ): Promise<void> {
    if (!item.service_booking_id) return;
    const booking = await this.serviceBookingRepo.findById(
      item.service_booking_id,
      { transaction: t, lock: t.LOCK.UPDATE },
    );
    if (!booking) return;
    if (booking.status !== BookingStatusEnum.HELD && booking.status !== BookingStatusEnum.CONFIRMED) return;
    await booking.update(
      { status: BookingStatusEnum.CANCELLED, cancelled_at: new Date(), cancel_reason: reason.slice(0, 300) },
      { transaction: t },
    );
  }

  /**
   * Customers cancel an appointment for a full refund until the store's
   * cutoff (booking_cancel_cutoff_hours before it starts); after that the
   * booking stands and is paid for.
   */
  private async assertBeforeCancelCutoff(order: OrderModel, t: Transaction): Promise<void> {
    const booking = (order.items ?? []).map((i) => i.service_booking).find(Boolean);
    if (!booking) return;
    const store = await StoreModel.findByPk(order.store_id, {
      attributes: ['id', 'booking_cancel_cutoff_hours'],
      transaction: t,
    });
    const cutoffHours = Number(store?.booking_cancel_cutoff_hours ?? 24);
    const starts = lagosInstant(String(booking.booking_date), String(booking.start_time));
    if (starts.getTime() - Date.now() < cutoffHours * 3_600_000) {
      throw new BadRequestException(
        `This appointment can no longer be cancelled: the store allows cancelling up to ${cutoffHours} hour(s) before it starts`,
      );
    }
  }

  /**
   * Nothing to ship: a paid order of only digital items is complete, and
   * its downloads are on the buyer's order page.
   */
  private async completeDigitalOrder(order: OrderModel, t: Transaction): Promise<void> {
    assertTransition(order.status, OrderStatusEnum.COMPLETED, order.fulfillment_mode);
    await order.update(
      { status: OrderStatusEnum.COMPLETED, completed_at: new Date() },
      { transaction: t },
    );
    await this.ledger.creditSale(order, t);
    await this.orderItemRepo.updateByOrderId(
      order.id,
      { status: OrderItemStatusEnum.COMPLETED },
      t,
    );
    await this.logStatusHistory(
      order.id,
      OrderStatusEnum.COMPLETED,
      'Digital order: downloads ready',
      'system',
      null,
      t,
    );
  }

  private async createDigitalDelivery(
    item: OrderItemModel,
    t: Transaction,
  ): Promise<void> {
    // variant_id is required: without it, confirming the payment failed and
    // the whole payment was rolled back
    await this.digitalDeliveryRepo.createWithTransaction(
      {
        order_item_id: item.id,
        variant_id: item.variant_id,
        status: 'pending',
      } as any,
      t,
    );
  }

  // ============================================================
  // PRIVATE — RESERVATION LINKING
  // ============================================================

  private async linkReservationsToOrderItems(
    orderId: number,
    reservationByVariantId: Map<number, InventoryReservationModel>,
    t: Transaction,
  ): Promise<void> {
    const items = await this.orderItemRepo.findAll({
      where: { order_id: orderId },
      transaction: t,
    });

    for (const item of items) {
      const reservation = reservationByVariantId.get(item.variant_id);
      if (reservation && !item.inventory_reservation_id) {
        await item.update(
          { inventory_reservation_id: reservation.id } as any,
          { transaction: t },
        );
      }
    }
  }

  /**
   * After an item is fulfilled (packed), a confirmed order moves to
   * processing through the normal, checked transition. Item progress never
   * sets any other order status: the vendor marks the order ready for
   * pickup, or ships it, with the order-level actions.
   */
  private async checkOrderFulfillmentStatus(
    order: OrderModel,
    t: Transaction,
  ): Promise<void> {
    if (order.status !== OrderStatusEnum.CONFIRMED) return;
    assertTransition(order.status, OrderStatusEnum.PROCESSING, order.fulfillment_mode);
    await order.update({ status: OrderStatusEnum.PROCESSING }, { transaction: t });
    await this.logStatusHistory(
      order.id,
      OrderStatusEnum.PROCESSING,
      'Order processing started (item packed)',
      'vendor',
      order.vendor_id,
      t,
    );
  }

  // ============================================================
  // PRIVATE — PAYMENT INIT FAILURE HANDLING
  // ============================================================

  /**
   * Called when payment initialization fails AFTER the checkout transaction
   * has committed. Releases all reservations and marks the session failed so
   * inventory is not stuck. Client can retry with a fresh idempotency key.
   */
  private async failCheckoutSafely(
    checkoutSessionId: number,
    reason: string,
  ): Promise<void> {
    try {
      await this.handlePaymentFailure(checkoutSessionId, reason, 'init_failed');
    } catch (err) {
      this.logger.error(
        `Failed to roll back checkout ${checkoutSessionId} after payment init error: ${(err as Error).message}`,
        (err as Error).stack,
      );
    }
  }

  // ============================================================
  // PRIVATE — CART LOADING / VALIDATION / GROUPING
  // ============================================================

  private async loadActiveCartForCheckout(
    customerId: number,
    t: Transaction,
    lock = true,
  ): Promise<CartModel> {
    const cart = lock
      ? await this.cartRepo.lockActiveCart(customerId, t)
      : await this.cartRepo.activeCartId(customerId, t).then((id) => (id ? { id } : null));
    if (!cart) {
      throw new BadRequestException('Cart is empty or already converted');
    }
    // The cart page never showed lines for variants the shop removed; drop
    // them rather than refuse a cart the customer can't fix.
    await dropRemovedVariantLines(cart.id, t);

    const hydrated = await this.cartRepo.findById(cart.id, {
      transaction: t,
      include: [
        {
          model: CartItemModel,
          as: 'items',
          include: [
            { model: InventoryReservationModel, as: 'inventory_reservation' },
            { model: ServiceBookingModel, as: 'service_booking' },
            {
              model: ProductVariantModel,
              as: 'variant',
              include: [{ model: ProductModel, as: 'product' }],
            },
            { model: StoreModel, as: 'store' },
          ],
        },
      ],
      subQuery: false,
    } as any);

    if (!hydrated?.items?.length) {
      throw new BadRequestException('Cart is empty or already converted');
    }
    await this.assertCartVariantsExist(hydrated.items, t);

    return hydrated;
  }

  /**
   * A line whose variant the shop has since removed can never be bought: say
   * which product, so the customer knows what to take out of the cart.
   */
  private async assertCartVariantsExist(items: CartItemModel[], t: Transaction): Promise<void> {
    const gone = items.filter((i) => !i.variant);
    if (!gone.length) return;
    const products = await ProductModel.findAll({
      where: { id: [...new Set(gone.map((i) => i.product_id))] },
      attributes: ['id', 'name'],
      paranoid: false,
      transaction: t,
    });
    const names = [...new Set(products.map((p) => p.name).filter(Boolean))];
    const what = names.length ? names.join(', ') : 'An item in your cart';
    const many = names.length > 1;
    throw new BadRequestException(
      `${what} ${many ? 'are' : 'is'} no longer available. Remove ${many ? 'them' : 'it'} from your cart to check out.`,
    );
  }

  private validateCartReservations(cartItems: CartItemModel[]): void {
    const now = new Date();
    for (const item of cartItems) {
      // What the product is now (it decides the order item's type), not what
      // the line was stored as: a line added as digital (no stock held)
      // whose product has since become physical must not be sold unreserved.
      const itemType = item.variant
        ? this.resolveFulfillmentType(item.variant as any)
        : (item.item_type ??
          (item.service_booking_id ? FulfillmentTypeEnum.SERVICE : FulfillmentTypeEnum.PHYSICAL));
      if (
        itemType !== FulfillmentTypeEnum.DIGITAL &&
        item.item_type === FulfillmentTypeEnum.DIGITAL
      ) {
        const name = orderItemName({ product: (item.variant as any)?.product }, `Item ${item.variant_id}`);
        throw new BadRequestException(
          `${name} has changed since it was added to your cart; remove it and add it again`,
        );
      }
      if (itemType === FulfillmentTypeEnum.PHYSICAL) {
        const r = item.inventory_reservation;
        if (!r) {
          throw new BadRequestException(
            `Item ${item.variant_id} has no inventory reservation`,
          );
        }
        if (r.status !== ReservationStatusEnum.HELD) {
          throw new BadRequestException(
            `Item ${item.variant_id} reservation is no longer held`,
          );
        }
        if (r.expires_at && r.expires_at < now) {
          throw new BadRequestException(
            `Item ${item.variant_id} reservation expired`,
          );
        }
      }

      if (itemType === FulfillmentTypeEnum.SERVICE) {
        const b = item.service_booking;
        if (!b) {
          throw new BadRequestException(
            `Service item ${item.variant_id} has no booking`,
          );
        }
        if (
          b.status !== BookingStatusEnum.HELD ||
          (b.held_until && new Date(b.held_until) < now)
        ) {
          throw new BadRequestException(
            `Service booking expired for variant ${item.variant_id}; pick a time again`,
          );
        }
      }
    }
  }

  private groupCartItemsByVendorAndStore(
    items: CartItemModel[],
  ): Array<{ vendorId: number; storeId: number; items: CartItemModel[] }> {
    const groups = new Map<string, CartItemModel[]>();
    for (const item of items) {
      const vendorId = item.variant?.vendor_id ?? item.store?.vendor_id;
      if (!vendorId) {
        throw new BadRequestException(
          `Cannot determine vendor for item ${item.id}`,
        );
      }
      // Each booked service is its own order: its own code, cancel window and payout.
      const key =
        this.vendorStoreKey(vendorId, item.store_id) +
        (item.service_booking_id ? `:booking:${item.service_booking_id}` : '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(item);
    }
    return Array.from(groups.entries()).map(([key, groupItems]) => {
      const [vendorId, storeId] = key.split(':').map(Number);
      return { vendorId, storeId, items: groupItems };
    });
  }

  private groupItemsByVendorAndStore(
    items: OrderItemDto[],
  ): Array<{ vendorId: number; storeId: number; items: OrderItemDto[] }> {
    const groups = new Map<string, OrderItemDto[]>();
    for (const item of items) {
      const key = this.vendorStoreKey(item.vendor_id, item.store_id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(item);
    }
    return Array.from(groups.entries()).map(([key, groupItems]) => {
      const [vendorId, storeId] = key.split(':').map(Number);
      return { vendorId, storeId, items: groupItems };
    });
  }

  private vendorStoreKey(vendorId: number, storeId: number): string {
    return `${vendorId}:${storeId}`;
  }

  // ============================================================
  // PRIVATE — PAYMENT
  // ============================================================

  /**
   * Where Flutterwave sends the shopper back: the custom domain they are
   * shopping on, but only if every order in the checkout is from the
   * business that domain is actively connected to. Anything else (no Origin,
   * ojalanta.com, an unknown or another shop's domain) gets APP_URL, so a
   * request can't send a shopper's payment return to a site of its choosing.
   */
  private async paymentReturnBase(session: CheckoutSessionModel): Promise<string> {
    const fallback = process.env.APP_URL ?? '';
    const origin = currentRequestOrigin();
    const host = origin?.startsWith('https://') ? hostFromOrigin(origin) : null;
    if (!host || !this.domains) return fallback;
    const orders = await this.orderRepo.findAll({
      where: { checkout_session_id: session.id },
      attributes: ['vendor_id'],
    });
    const vendors = [...new Set(orders.map((o) => o.vendor_id))];
    if (vendors.length !== 1) return fallback;
    return (await this.domains.isActiveDomainOf(vendors[0], host)) ? `https://${host}` : fallback;
  }

  /**
   * Open a Flutterwave payment page for a checkout. Each attempt gets its own
   * tx_ref (see payments/tx-ref.ts); the checkout is only marked paid once
   * CheckoutPaymentService has verified the transaction with Flutterwave.
   */
  private async initializePayment(
    session: CheckoutSessionModel,
    _address: AddressSnapshot | null,
  ): Promise<string> {
    const customer = await CustomerModel.findByPk(session.customer_id, {
      include: [{ model: UserModel, as: 'user' }],
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const email = customer.user?.email;
    if (!email) {
      throw new BadRequestException('Customer has no email address for payment');
    }

    const attempt = (session.metadata?.payment_attempts ?? 0) + 1;
    await session.update({
      metadata: { ...(session.metadata ?? {}), payment_attempts: attempt },
    });

    return this.flutterwave.initializePayment({
      txRef: toTxRef(session.checkout_reference, attempt),
      amount: Number(session.total_amount),
      currency: session.currency,
      redirectUrl: `${await this.paymentReturnBase(session)}/checkout/callback`,
      customer: {
        email,
        phone: customer.user?.phone_number ?? undefined,
        name: customer.user?.fullName ?? undefined,
      },
      meta: {
        checkout_session_id: session.id,
        checkout_reference: session.checkout_reference,
      },
    });
  }

  // ============================================================
  // PRIVATE — SMALL HELPERS
  // ============================================================

  private async getCustomerSessionIds(customerId: number): Promise<number[]> {
    const sessions = await this.checkoutSessionRepo.findAll({
      where: { customer_id: customerId },
      attributes: ['id'],
    });
    return sessions.map((s) => s.id);
  }

  private resolveFulfillmentType(
    variant: ProductVariantModel & { product?: ProductModel },
  ): FulfillmentTypeEnum {
    const productType = variant?.product?.product_type;
    if (productType === 'service') return FulfillmentTypeEnum.SERVICE;
    if (productType === 'digital') return FulfillmentTypeEnum.DIGITAL;
    return FulfillmentTypeEnum.PHYSICAL;
  }

  /**
   * How an order is fulfilled. Any physical item makes it a delivery (the
   * checkout collects a shipping address; stores have no pickup setting
   * yet). Otherwise service orders are appointments and the rest digital.
   */
  private resolveFulfillmentMode(
    types: Set<FulfillmentTypeEnum>,
  ): 'appointment' | 'digital' | 'delivery' | 'pickup' {
    if (types.has(FulfillmentTypeEnum.PHYSICAL)) return 'delivery';
    if (types.has(FulfillmentTypeEnum.SERVICE)) return 'appointment';
    return 'digital';
  }

  /**
   * Flat delivery fee in the checkout currency, configurable per
   * environment until stores set their own rates:
   *   SHIPPING_BASE_FEE   per order               (default 1500)
   *   SHIPPING_FEE_PER_5KG  each 5 kg above 5 kg  (default 500)
   */
  private calculateShipping(totalWeightKg: number, _itemCount: number): number {
    const base = envAmount('SHIPPING_BASE_FEE', 1500);
    const per5kg = envAmount('SHIPPING_FEE_PER_5KG', 500);
    let cost = base;
    if (totalWeightKg > 5) cost += Math.ceil((totalWeightKg - 5) / 5) * per5kg;
    return round2(cost);
  }

  private generateOrderReference(): string {
    const now = new Date();
    const datePart =
      `${now.getFullYear()}` +
      `${String(now.getMonth() + 1).padStart(2, '0')}` +
      `${String(now.getDate()).padStart(2, '0')}`;
    return `ORD-${datePart}-${nanoid(8).toUpperCase()}`;
  }

  private generateCheckoutReference(): string {
    const now = new Date();
    const datePart =
      `${now.getFullYear()}` +
      `${String(now.getMonth() + 1).padStart(2, '0')}` +
      `${String(now.getDate()).padStart(2, '0')}`;
    return `MKT-${datePart}-${nanoid(8).toUpperCase()}`;
  }

  private isCustomerCancellable(status: OrderStatusEnum): boolean {
    return (
      status === OrderStatusEnum.PENDING_PAYMENT ||
      status === OrderStatusEnum.CONFIRMED ||
      status === OrderStatusEnum.PROCESSING
    );
  }

  private async logStatusHistory(
    orderId: number,
    status: OrderStatusEnum,
    notes: string,
    actorType: string,
    actorId: number | null,
    t: Transaction,
  ): Promise<void> {
    await this.orderStatusHistoryRepo.createWithTransaction(
      {
        order_id: orderId,
        status,
        notes,
        actor_type: actorType,
        actor_id: actorId,
      } as any,
      t,
    );
  }

  // ============================================================
  // LOOKUPS
  // ============================================================

  async findOrderByReference(
    orderReference: string,
  ): Promise<OrderModel | null> {
    return this.orderRepo.findOne({
      where: { order_reference: orderReference },
    });
  }

  async findOrderByPaymentReference(
    paymentReference: string,
  ): Promise<OrderModel | null> {
    return this.orderRepo.findOne({
      include: [
        {
          model: CheckoutSessionModel,
          as: 'checkout_session',
          required: true,
          where: { payment_reference: paymentReference },
        },
      ],
    });
  }

  async findSessionByPaymentReference(
    paymentReference: string,
  ): Promise<CheckoutSessionModel | null> {
    return this.checkoutSessionRepo.findOne({
      where: { payment_reference: paymentReference },
    });
  }
}

/** Statuses that wait for a handover code. */
/** Booking fields customers and vendors see on an order item. */
export const BOOKING_VIEW = ['id', 'booking_date', 'start_time', 'end_time', 'status', 'checked_in_at', 'cancelled_at', 'cancel_reason', 'notes'];

export const HANDOVER_STATUSES: readonly OrderStatusEnum[] = [
  OrderStatusEnum.OUT_FOR_DELIVERY,
  OrderStatusEnum.READY_FOR_PICKUP,
];

function handoverNote(what: string, actor: HandoverActor): string {
  switch (actor.by) {
    case 'vendor':
    case 'rider':
      return `${what}: handover code confirmed by the ${actor.by}`;
    case 'customer':
      return `${what}: confirmed by the customer`;
    case 'admin':
      return `${what}: marked by a platform admin${actor.reason ? ` (${actor.reason})` : ''}`;
    default:
      return `${what}: confirmed automatically${actor.reason ? ` (${actor.reason})` : ''}`;
  }
}
