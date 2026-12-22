/**
 * Duplicate and excess payments (V1 sprint FIN-4): a second successful
 * charge for a paid checkout, sequential or racing, is flagged for staff and
 * never confirms anything; an overpayment confirms and is flagged.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct, paidOrder } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService, PaymentOutcome } from 'src/modules/vendor/orders/payments/checkout-payment.service';

describe('duplicate payments', () => {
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
  });
  const admin = () => as(adminToken);

  /** A checkout of one product, not paid. */
  async function unpaidOrder(price = 10000) {
    const shop = await makeProduct(t.sequelize, { price, stock: 100 });
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
    } as any);
    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    const order = await m().OrderModel.findByPk(orders[0].id);
    return { shop, buyer, order };
  }

  describe('FIN-4 duplicate payments', () => {
    const problems = async () => (await admin().get('/admin/payments/problems')).body.data as any[];

    it('a second successful charge on a paid checkout is flagged, not applied', async () => {
      const { order, tx } = await paidOrder(t, { price: 10000 });
      const session = await m().CheckoutSessionModel.findByPk(order.checkout_session_id);
      const second = t.flutterwave.pay('successful');
      const res = await t.app.get(CheckoutPaymentService).handleWebhook(second.id);
      expect(res.outcome).toBe(PaymentOutcome.DUPLICATE_PAYMENT);

      await session.reload();
      expect(session.payment_reference).toBe(String(tx.id));
      await order.reload();
      expect(order.amount_paid).toBe(order.total_amount);
      const flagged = (await problems()).find((p) => p.transaction_id === String(second.id));
      expect(flagged).toMatchObject({ kind: 'duplicate_payment', checkout: { id: session.id } });
      expect((await problems()).find((p) => p.transaction_id === String(tx.id))).toBeUndefined();
    });

    it('two different successful charges racing: one confirms, the other is flagged', async () => {
      const { order } = await unpaidOrder();
      const one = t.flutterwave.pay('successful');
      const two = t.flutterwave.pay('successful');
      const payments = t.app.get(CheckoutPaymentService);
      const outcomes = (await Promise.all([payments.apply(one, 'webhook'), payments.apply(two, 'redirect')])).map((r) => r.outcome);
      expect(outcomes.sort()).toEqual([PaymentOutcome.CONFIRMED, PaymentOutcome.DUPLICATE_PAYMENT].sort());

      const session = await m().CheckoutSessionModel.findByPk(order.checkout_session_id);
      const loser = String(session.payment_reference) === String(one.id) ? two : one;
      const flagged = (await problems()).find((p) => p.transaction_id === String(loser.id));
      expect(flagged?.kind).toBe('duplicate_payment');
      await order.reload();
      expect(order.status).toBe('confirmed');
      expect(order.amount_paid).toBe(order.total_amount);
      expect(await m().OrderStatusHistoryModel.count({ where: { order_id: order.id, status: 'confirmed' } })).toBe(1);
    });

    it('replaying the same transaction is harmless', async () => {
      const { tx } = await paidOrder(t, { price: 10000 });
      const res = await t.app.get(CheckoutPaymentService).apply(tx, 'redirect');
      expect([PaymentOutcome.CONFIRMED, PaymentOutcome.ALREADY_PAID]).toContain(res.outcome);
      expect((await problems()).find((p) => p.transaction_id === String(tx.id))).toBeUndefined();
    });

    it('an overpayment confirms the checkout and is flagged for review', async () => {
      const { order } = await unpaidOrder();
      const tx = t.flutterwave.pay('successful', { amount: 12250 + 500 });
      const res = await t.app.get(CheckoutPaymentService).handleWebhook(tx.id);
      expect(res.outcome).toBe(PaymentOutcome.OVERPAID);
      expect(res.payment_status).toBe('paid');
      await order.reload();
      expect(order.status).toBe('confirmed');
      const flagged = (await problems()).find((p) => p.transaction_id === String(tx.id));
      expect(flagged).toMatchObject({ kind: 'overpaid' });
      expect(Number(flagged.amount)).toBe(12750);
    });
  });
});
