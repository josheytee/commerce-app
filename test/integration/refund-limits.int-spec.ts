/**
 * Refunds never exceed what was paid (V1 sprint FIN-1, FIN-2). The audit
 * reproduced: a 3,000 refund in flight, then cancelling the order created a
 * pending 12,250 refund (15,250 requested on 12,250 paid).
 */
import * as request from 'supertest';
import { PaymentProviderError } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, paidOrder } from './fixtures';

describe('refund limits', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    process.env.PLATFORM_COMMISSION_RATE = '0.10';
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    delete process.env.PLATFORM_COMMISSION_RATE;
    await t?.close();
  });

  const as = (token: string) => ({
    get: (u: string) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
    post: (u: string, body: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body),
    patch: (u: string, body: any = {}) => http().patch(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body),
  });
  const admin = () => as(adminToken);
  const refundsOf = (orderId: number) =>
    m().RefundModel.findAll({ where: { order_id: orderId }, order: [['id', 'ASC']], raw: true });
  const sum = (rows: any[]) => rows.reduce((s, r) => s + Number(r.amount), 0);

  describe('FIN-1 refunds never exceed what was paid', () => {
    it('cancelling while a partial refund is in flight refunds only the rest', async () => {
      const { order, orders } = await paidOrder(t, { price: 10000 });
      const paid = Number(order.amount_paid);
      expect(paid).toBe(12250);

      t.flutterwave.refundStatus = 'pending';
      const partial = await admin().post(`/admin/orders/${order.id}/refunds`, { amount: 3000, reason: 'Goodwill' });
      t.flutterwave.refundStatus = 'completed';
      expect(partial.body.data.status).toBe('processing');

      await orders.cancelOrder(order.id, 'Changed my mind', 'customer', order.customer_id);
      const refunds = await refundsOf(order.id);
      expect(refunds).toHaveLength(2);
      expect(Number(refunds[1].amount)).toBe(9250);
      expect(sum(refunds)).toBe(paid);
    });

    it('sending a pending refund re-checks what is left to refund', async () => {
      const { order, orders } = await paidOrder(t, { price: 10000 });
      await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
      // A second full pending refund, as the bug used to create
      const [first] = await refundsOf(order.id);
      const dup = await m().RefundModel.create({
        order_id: order.id, amount: first.amount, reason: 'order_cancelled', status: 'pending', metadata: {},
      });

      const sent = await admin().post(`/admin/refunds/${first.id}/process`);
      expect(sent.body.data.status).toBe('completed');
      const again = await admin().post(`/admin/refunds/${dup.id}/process`);
      expect(again.status).toBe(409);
      expect(again.body.message).toMatch(/left to refund/);
      expect(t.flutterwave.refunds.filter((r) => Number(r.amount) === Number(first.amount)).length).toBeGreaterThan(0);
      await order.reload();
      expect(order.amount_refunded).toBe(order.amount_paid);
    });

    it('a pending refund that would overlap one in flight is refused', async () => {
      const { order } = await paidOrder(t, { price: 10000 });
      // Two pending refunds that together exceed the payment
      const a = await m().RefundModel.create({ order_id: order.id, amount: '8000.00', reason: 'admin_refund', status: 'pending', metadata: {} });
      const b = await m().RefundModel.create({ order_id: order.id, amount: '8000.00', reason: 'admin_refund', status: 'pending', metadata: {} });
      t.flutterwave.refundStatus = 'pending';
      expect((await admin().post(`/admin/refunds/${a.id}/process`)).body.data.status).toBe('processing');
      t.flutterwave.refundStatus = 'completed';
      const res = await admin().post(`/admin/refunds/${b.id}/process`);
      expect(res.status).toBe(409);
      expect((await m().RefundModel.findByPk(b.id)).status).toBe('pending');
    });
  });

  describe('FIN-2 duplicate cancellation', () => {
    it('concurrent cancels of one paid order create one refund', async () => {
      const { order, orders } = await paidOrder(t, { price: 10000 });
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => orders.cancelOrder(order.id, 'Twice', 'customer', order.customer_id)),
      );
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      const refunds = await refundsOf(order.id);
      expect(refunds).toHaveLength(1);
      expect(Number(refunds[0].amount)).toBe(Number(order.amount_paid));
    });

    it('cancelling a cancelled order over HTTP is a no-op', async () => {
      const { order, buyer } = await paidOrder(t, { price: 10000 });
      const token = await login(t.app, buyer.user.email);
      expect((await as(token).patch(`/orders/${order.id}/cancel`, { reason: 'one' })).status).toBe(200);
      const again = await as(token).patch(`/orders/${order.id}/cancel`, { reason: 'two' });
      expect(again.status).toBe(200);
      expect(again.body.data.status).toBe('cancelled');
      expect(await refundsOf(order.id)).toHaveLength(1);
    });
  });

  describe('review fixes: failed retries and voiding refunds', () => {
    it('a failed partial refund cannot be retried over a pending cancel refund', async () => {
      const { order, orders } = await paidOrder(t, { price: 10000 });
      const paid = Number(order.amount_paid);
      t.flutterwave.failNextRefund = new PaymentProviderError('refused', 400);
      const a = (await admin().post(`/admin/orders/${order.id}/refunds`, { amount: 3000, reason: 'Goodwill' })).body.data;
      expect(a.status).toBe('failed');

      await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
      const b = (await refundsOf(order.id)).find((r: any) => r.status === 'pending');
      expect(Number(b.amount)).toBe(paid); // the failed one moved no money

      // Retrying A would leave B (the full amount) stuck: refused
      const retry = await admin().post(`/admin/refunds/${a.id}/process`);
      expect(retry.status).toBe(409);
      expect((await admin().post(`/admin/refunds/${b.id}/process`)).body.data.status).toBe('completed');
      await order.reload();
      expect(order.amount_refunded).toBe(order.amount_paid);

    });
  });
});
