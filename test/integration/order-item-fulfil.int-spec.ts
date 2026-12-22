/**
 * Item-level fulfilment (V1 sprint FIN-3). The audit reproduced: an unpaid
 * delivery order moved to ready_for_pickup by fulfilling its item, and a
 * cancelled paid order revived the same way and then cancelled again, which
 * created a second full refund.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct, makeService, lagosDate, paidOrder } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';

describe('order item fulfilment', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const as = (token: string) => ({
    patch: (u: string, body: any = {}) => http().patch(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body),
  });
  const refundsOf = (orderId: number) =>
    m().RefundModel.findAll({ where: { order_id: orderId }, order: [['id', 'ASC']], raw: true });
  const sum = (rows: any[]) => rows.reduce((s, r) => s + Number(r.amount), 0);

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

  async function fulfilItem(shop: any, orderId: number) {
    const token = await login(t.app, shop.owner.email);
    const item = await m().OrderItemModel.findOne({ where: { order_id: orderId } });
    return as(token).patch(`/vendors/${shop.vendor.id}/orders/${orderId}/items/${item.id}/fulfill`, {});
  }

  describe('FIN-3 item fulfilment', () => {
    it('an unpaid delivery order cannot be fulfilled, and never reaches ready_for_pickup', async () => {
      const { shop, order } = await unpaidOrder();
      const res = await fulfilItem(shop, order.id);
      expect(res.status).toBe(400);
      await order.reload();
      expect(order.status).toBe('pending_payment');
      const item = await m().OrderItemModel.findOne({ where: { order_id: order.id } });
      expect(item.fulfilled_quantity).toBe(0);
    });

    it('a cancelled paid order cannot be fulfilled; cancelling again creates no second refund', async () => {
      const { shop, order, orders } = await paidOrder(t, { price: 10000 });
      await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
      expect(await refundsOf(order.id)).toHaveLength(1);

      const res = await fulfilItem(shop, order.id);
      expect(res.status).toBe(400);
      await order.reload();
      expect(order.status).toBe('cancelled');

      await orders.cancelOrder(order.id, 'Again', 'vendor', null);
      const refunds = await refundsOf(order.id);
      expect(refunds).toHaveLength(1);
      expect(sum(refunds)).toBeCloseTo(Number(order.amount_paid), 2);
    });

    it('fulfilling every item of a paid delivery order starts processing, not ready_for_pickup', async () => {
      const { shop, order } = await paidOrder(t, { price: 10000 });
      const res = await fulfilItem(shop, order.id);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'FULFILLED', fulfilled_quantity: 1 });
      await order.reload();
      expect(order.status).toBe('processing');
      // and the normal delivery flow still works from there
      await t.app.get(OrderService).shipOrder(order.id, 'TRK-1', 'GIG');
      await order.reload();
      expect(order.status).toBe('out_for_delivery');
    });

    it('a cancelled item cannot be fulfilled', async () => {
      const { shop, order } = await paidOrder(t, { price: 10000 });
      await m().OrderItemModel.update({ status: 'cancelled' }, { where: { order_id: order.id } });
      expect((await fulfilItem(shop, order.id)).status).toBe(400);
      await order.reload();
      expect(order.status).toBe('confirmed');
    });

    it('appointment and digital orders are not fulfilled item by item', async () => {
      const svc = await makeService(t.sequelize, { price: 5000 });
      const buyer = await makeCustomer(t.sequelize);
      await t.app.get(CartService).addToCart(buyer.customer.id, {
        product_id: svc.product.id, product_variant_id: svc.variant.id, store_id: svc.store.id,
        quantity: 1, booking_date: lagosDate(3), start_time: '10:00',
      } as any);
      const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, undefined, randomUUID());
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      expect((await fulfilItem(svc, orders[0].id)).status).toBe(400);
      expect((await m().OrderModel.findByPk(orders[0].id)).status).toBe('confirmed');
    });
  });
});
