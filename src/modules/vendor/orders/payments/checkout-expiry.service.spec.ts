jest.mock('nanoid', () => ({ nanoid: () => 'TESTID00' }));

import { CheckoutExpiryService } from './checkout-expiry.service';
import { PaymentOutcome } from './checkout-payment.service';
import { OrderService } from '../order.service';
import { OrderStatusEnum, PaymentStatusEnum } from 'src/shared';
import { jobReports, resetJobsForTests, runJob, scheduleJob } from 'src/shared/background-jobs';

const REF = 'MKT-20261217-ABCDEFGH';

function setup(sessions: any[]) {
  const orders = {
    findExpiredOpenCheckouts: jest.fn().mockResolvedValue(sessions),
    expireCheckout: jest.fn().mockResolvedValue(true),
  };
  const payments = { apply: jest.fn(), retryFailed: jest.fn().mockResolvedValue(0) };
  const flutterwave = { findTransactionByReference: jest.fn().mockResolvedValue(null) };
  const reservations = { expireStaleReservations: jest.fn().mockResolvedValue(2) };
  const sweep = new CheckoutExpiryService(orders as any, payments as any, flutterwave as any, reservations as any);
  return { sweep, orders, payments, flutterwave, reservations };
}

describe('CheckoutExpiryService.sweep', () => {
  it('a failing sweep fails its job run, so the heartbeat (and /health) sees it', async () => {
    const s = setup([]);
    s.payments.retryFailed.mockRejectedValue(new Error('db down'));
    await expect(s.sweep.sweep()).rejects.toThrow('db down');

    resetJobsForTests();
    clearInterval(scheduleJob('checkout-expiry', 60_000, () => s.sweep.sweep()));
    await runJob('checkout-expiry', () => s.sweep.sweep());
    expect(jobReports()[0]).toMatchObject({ failures_in_a_row: 1, last_error: 'db down', last_succeeded_at: null });
    expect(jobReports(Date.now() + 4 * 60_000)[0].stale).toBe(true);

    // and the next run is not skipped as "still running"
    s.payments.retryFailed.mockResolvedValue(0);
    await runJob('checkout-expiry', () => s.sweep.sweep());
    expect(jobReports()[0].failures_in_a_row).toBe(0);
    resetJobsForTests();
  });

  it('expires an unpaid checkout after checking every attempt', async () => {
    const s = setup([{ id: 9, checkout_reference: REF, metadata: { payment_attempts: 2 } }]);
    const res = await s.sweep.sweep();
    expect(s.flutterwave.findTransactionByReference.mock.calls.map((c) => c[0])).toEqual([`${REF}-R2`, REF]);
    expect(s.orders.expireCheckout).toHaveBeenCalledWith(9);
    expect(res).toEqual({ expired: 1, recovered: 0, reservations: 2 });
  });

  it('first retries payments that came through but failed to apply', async () => {
    const s = setup([]);
    s.payments.retryFailed.mockResolvedValue(2);
    const res = await s.sweep.sweep();
    expect(s.payments.retryFailed).toHaveBeenCalled();
    expect(res.recovered).toBe(2);
  });

  it('applies a payment whose webhook was missed instead of expiring', async () => {
    const s = setup([{ id: 9, checkout_reference: REF, metadata: {} }]);
    s.flutterwave.findTransactionByReference.mockResolvedValue({ status: 'successful' });
    s.payments.apply.mockResolvedValue({ outcome: PaymentOutcome.CONFIRMED });
    const res = await s.sweep.sweep();
    expect(s.payments.apply).toHaveBeenCalledWith({ status: 'successful' }, 'sweep');
    expect(s.orders.expireCheckout).not.toHaveBeenCalled();
    expect(res.recovered).toBe(1);
  });

  it('still expires when the successful payment did not cover the checkout', async () => {
    const s = setup([{ id: 9, checkout_reference: REF, metadata: { payment_attempts: 1 } }]);
    s.flutterwave.findTransactionByReference.mockResolvedValue({ status: 'successful' });
    s.payments.apply.mockResolvedValue({ outcome: PaymentOutcome.AMOUNT_MISMATCH });
    await s.sweep.sweep();
    expect(s.orders.expireCheckout).toHaveBeenCalledWith(9);
  });

  it('leaves the checkout open when Flutterwave cannot be reached', async () => {
    const s = setup([{ id: 9, checkout_reference: REF, metadata: { payment_attempts: 1 } }]);
    s.flutterwave.findTransactionByReference.mockRejectedValue(new Error('timeout'));
    const res = await s.sweep.sweep();
    expect(s.orders.expireCheckout).not.toHaveBeenCalled();
    expect(res.expired).toBe(0);
    expect(s.reservations.expireStaleReservations).toHaveBeenCalled();
  });
});

describe('OrderService.expireCheckout', () => {
  function service(session: any) {
    const svc: any = Object.create(OrderService.prototype);
    svc.sequelize = { transaction: jest.fn(async (fn: any) => fn({ LOCK: { UPDATE: 'UPDATE' } })) };
    svc.checkoutSessionRepo = { findById: jest.fn().mockResolvedValue(session) };
    svc.orderItemRepo = { updateByOrderId: jest.fn() };
    svc.reservationService = { releaseReservation: jest.fn() };
    svc.logStatusHistory = jest.fn();
    svc.cancelServiceBooking = jest.fn();
    return svc;
  }
  const order = () => {
    const o: any = { id: 1, status: OrderStatusEnum.PENDING_PAYMENT, items: [{ fulfillment_type: 'physical', inventory_reservation_id: 77 }] };
    o.update = jest.fn(async (v: any) => Object.assign(o, v));
    return o;
  };
  const session = (over: any) => {
    const s: any = { id: 9, payment_status: PaymentStatusEnum.PENDING, expires_at: new Date(Date.now() - 3600_000), orders: [order()], ...over };
    s.update = jest.fn(async (v: any) => Object.assign(s, v));
    return s;
  };

  it('expires an overdue checkout and releases its stock', async () => {
    const s = session({});
    const svc = service(s);
    await expect(svc.expireCheckout(9)).resolves.toBe(true);
    expect(s.payment_status).toBe(PaymentStatusEnum.EXPIRED);
    expect(s.orders[0].status).toBe(OrderStatusEnum.CANCELLED);
    expect(svc.reservationService.releaseReservation).toHaveBeenCalledWith(77, expect.anything(), 'checkout_expired', { type: 'system', id: null });
  });

  it('keeps a checkout still inside its payment grace', async () => {
    const s = session({ expires_at: new Date(Date.now() - 60_000) });
    const svc = service(s);
    await expect(svc.expireCheckout(9)).resolves.toBe(false);
    expect(svc.reservationService.releaseReservation).not.toHaveBeenCalled();
  });

  it('does nothing to a checkout paid meanwhile', async () => {
    const s = session({ payment_status: PaymentStatusEnum.PAID });
    const svc = service(s);
    await expect(svc.expireCheckout(9)).resolves.toBe(false);
    expect(s.update).not.toHaveBeenCalled();
  });
});
