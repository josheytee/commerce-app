jest.mock('nanoid', () => ({ nanoid: () => 'TESTID00' }));

import { BadRequestException } from '@nestjs/common';
import { OrderService } from './order.service';
import { canTransition } from './order-transitions';
import { RefundModel } from 'src/infrastructure/database/models/refund.model';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { FulfillmentTypeEnum, OrderStatusEnum as S, PaymentStatusEnum } from 'src/shared';

describe('order transitions', () => {
  it('lets paid, unshipped orders be cancelled', () => {
    expect(canTransition(S.CONFIRMED, S.CANCELLED)).toBe(true);
    expect(canTransition(S.PROCESSING, S.CANCELLED)).toBe(true);
    expect(canTransition(S.READY_FOR_PICKUP, S.CANCELLED)).toBe(true);
  });
  it('does not cancel shipped or finished orders', () => {
    expect(canTransition(S.OUT_FOR_DELIVERY, S.CANCELLED)).toBe(false);
    expect(canTransition(S.DELIVERED, S.CANCELLED)).toBe(false);
    expect(canTransition(S.COMPLETED, S.CANCELLED)).toBe(false);
  });
  it('does not skip steps', () => {
    expect(canTransition(S.CONFIRMED, S.DELIVERED)).toBe(false);
    expect(canTransition(S.PENDING_PAYMENT, S.PROCESSING)).toBe(false);
  });
  it('appointments: check-in, then done; no shipping; no cancel after check-in', () => {
    const A = 'appointment';
    expect(canTransition(S.CONFIRMED, S.PROCESSING, A)).toBe(true);
    expect(canTransition(S.PROCESSING, S.COMPLETED, A)).toBe(true);
    expect(canTransition(S.CONFIRMED, S.COMPLETED, A)).toBe(true); // no-show
    expect(canTransition(S.CONFIRMED, S.CANCELLED, A)).toBe(true);
    expect(canTransition(S.PROCESSING, S.CANCELLED, A)).toBe(false);
    expect(canTransition(S.CONFIRMED, S.OUT_FOR_DELIVERY, A)).toBe(false);
    expect(canTransition(S.CONFIRMED, S.READY_FOR_PICKUP, A)).toBe(false);
    expect(canTransition(S.CONFIRMED, S.COMPLETED)).toBe(false);
  });
});

function makeService(order: any, session?: any) {
  const svc: any = Object.create(OrderService.prototype);
  const t = { LOCK: { UPDATE: 'UPDATE' } };
  svc.sequelize = { transaction: jest.fn(async (...args: any[]) => args[args.length - 1](t)) };
  svc.orderRepo = { findById: jest.fn().mockResolvedValue(order) };
  svc.orderItemRepo = { updateByOrderId: jest.fn() };
  svc.shipmentRepo = { updateByOrderId: jest.fn(), findOne: jest.fn(), createWithTransaction: jest.fn() };
  svc.checkoutSessionRepo = { findById: jest.fn().mockResolvedValue(session) };
  svc.reservationService = { restockReservation: jest.fn(), releaseReservation: jest.fn() };
  svc.serviceBookingRepo = {};
  svc.logStatusHistory = jest.fn();
  svc.cancelServiceBooking = jest.fn();
  svc.ledger = { creditSale: jest.fn(), debitRefund: jest.fn() };
  svc.notify = { toCustomer: jest.fn(), orderPaid: jest.fn() };
  return svc;
}

function order(status: S, extra: any = {}) {
  const o: any = {
    id: 1,
    status,
    checkout_session_id: 9,
    vendor_id: 4,
    amount_paid: '10750.00',
    amount_refunded: '0.00',
    items: [{ fulfillment_type: FulfillmentTypeEnum.PHYSICAL, inventory_reservation_id: 77 }],
    ...extra,
  };
  o.update = jest.fn(async (v: any) => Object.assign(o, v));
  return o;
}

describe('cancelOrder', () => {
  // The vendor row lock taken before a refund is recorded
  beforeEach(() => jest.spyOn(VendorModel, 'findByPk').mockResolvedValue({ id: 1 } as any));
  afterEach(() => jest.restoreAllMocks());

  it('restocks and records a pending refund for a paid order', async () => {
    jest.spyOn(RefundModel, 'sum').mockResolvedValue(0 as any);
    const create = jest.spyOn(RefundModel, 'create').mockResolvedValue({} as any);
    const o = order(S.CONFIRMED);
    const svc = makeService(o);
    await svc.cancelOrder(1, 'out of stock', 'vendor', 4);
    expect(svc.reservationService.restockReservation).toHaveBeenCalledWith(77, expect.anything(), { type: 'vendor_user', id: null });
    expect(o.status).toBe(S.CANCELLED);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: 1, amount: '10750.00', status: 'pending' }),
      expect.anything(),
    );
  });

  it('refunds only what has not been refunded yet', async () => {
    jest.spyOn(RefundModel, 'sum').mockResolvedValue(0 as any);
    const create = jest.spyOn(RefundModel, 'create').mockResolvedValue({} as any);
    const svc = makeService(order(S.PROCESSING, { amount_refunded: '750.00' }));
    await svc.cancelOrder(1, undefined, 'customer', 3);
    expect(create.mock.calls[0][0]).toMatchObject({ amount: '10000.00' });
  });

  it('leaves out refunds still pending or being sent (FIN-1)', async () => {
    const sum = jest.spyOn(RefundModel, 'sum').mockResolvedValue('3000.00' as any);
    const create = jest.spyOn(RefundModel, 'create').mockResolvedValue({} as any);
    const svc = makeService(order(S.PROCESSING, { amount_refunded: '750.00' }));
    await svc.cancelOrder(1, undefined, 'customer', 3);
    expect(sum.mock.calls[0][1]).toMatchObject({ where: { order_id: 1 } });
    expect(create.mock.calls[0][0]).toMatchObject({ amount: '7000.00' });
  });

  it('records no refund when refunds in flight already cover the payment', async () => {
    jest.spyOn(RefundModel, 'sum').mockResolvedValue('10750.00' as any);
    const create = jest.spyOn(RefundModel, 'create').mockResolvedValue({} as any);
    const svc = makeService(order(S.CONFIRMED));
    await svc.cancelOrder(1, undefined, 'customer', 3);
    expect(create).not.toHaveBeenCalled();
  });

  it('will not cancel a shipped order', async () => {
    const svc = makeService(order(S.OUT_FOR_DELIVERY));
    await expect(svc.cancelOrder(1, undefined, 'vendor', 4)).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.reservationService.restockReservation).not.toHaveBeenCalled();
  });

  it('will not let a vendor cancel an unpaid order', async () => {
    const svc = makeService(order(S.PENDING_PAYMENT));
    await expect(svc.cancelOrder(1, undefined, 'vendor', 4)).rejects.toBeInstanceOf(BadRequestException);
  });

  it("cancels the customer's whole unpaid checkout and releases its stock", async () => {
    const o = order(S.PENDING_PAYMENT);
    const session: any = { id: 9, customer_id: 3, payment_status: PaymentStatusEnum.PENDING, orders: [o] };
    session.update = jest.fn(async (v: any) => Object.assign(session, v));
    const svc = makeService(o, session);
    await svc.cancelOrder(1, 'changed my mind', 'customer', 3);
    expect(session.payment_status).toBe(PaymentStatusEnum.CANCELLED);
    expect(svc.reservationService.releaseReservation).toHaveBeenCalledWith(77, expect.anything(), 'checkout_cancelled', { type: 'customer', id: 3 });
    expect(o.status).toBe(S.CANCELLED);
  });

  it('will not cancel a checkout that was paid meanwhile', async () => {
    const o = order(S.PENDING_PAYMENT);
    const session: any = { id: 9, payment_status: PaymentStatusEnum.PAID, orders: [o], update: jest.fn() };
    const svc = makeService(o, session);
    await expect(svc.cancelOrder(1, undefined, 'customer', 3)).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.reservationService.releaseReservation).not.toHaveBeenCalled();
  });
});

describe('updateOrderStatus', () => {
  it('refuses payment statuses', async () => {
    const svc = makeService(order(S.CONFIRMED));
    await expect(svc.updateOrderStatus(1, S.PAID, 4)).rejects.toThrow(/payment or refund flow/);
  });
  it('sends shipping through the ship endpoint', async () => {
    const svc = makeService(order(S.PROCESSING));
    await expect(svc.updateOrderStatus(1, S.OUT_FOR_DELIVERY, 4)).rejects.toThrow(/ship endpoint/);
  });
});
