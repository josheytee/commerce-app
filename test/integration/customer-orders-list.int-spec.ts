/**
 * The customer's order list (V1 sprint WF-5, contract C2): filter by the
 * real status values and search by order reference or item name.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';

describe('customer orders list', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let token: string;
  let paid: any;
  let unpaid: any;
  let otherBuyersOrder: any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const buyer = await makeCustomer(t.sequelize);
    token = await login(t.app, buyer.user.email);
    const buy = async (customer: any, name: string, pay: boolean) => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 5 });
      await shop.product.update({ name });
      await t.app.get(CartService).addToCart(customer.customer.id, {
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
      } as any);
      const { orders } = await t.app.get(OrderService).createCheckoutFromCart(customer.customer.id, customer.address.id, randomUUID());
      if (pay) await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      return orders[0];
    };
    paid = await buy(buyer, 'Blue Ankara Dress', true);
    unpaid = await buy(buyer, 'Leather Sandals 100%_off', false);
    otherBuyersOrder = await buy(await makeCustomer(t.sequelize), 'Blue Ankara Dress', true);
  });
  afterAll(async () => t?.close());

  const list = (query: string) =>
    http().get(`/api/v1/orders${query}`).set('Authorization', `Bearer ${token}`);
  const ids = (res: any) => res.body.data.orders.map((o: any) => o.id);

  it('filters by the real status values', async () => {
    expect(ids(await list('?status=pending_payment'))).toEqual([unpaid.id]);
    expect(ids(await list('?status=confirmed'))).toEqual([paid.id]);
    expect(ids(await list('?status=cancelled'))).toEqual([]);
    expect((await list('?status=pending')).status).toBe(400);
  });

  it('searches the item name or order reference, case-insensitively, within the customer\'s orders', async () => {
    expect(ids(await list('?search=ankara'))).toEqual([paid.id]);
    expect(ids(await list('?search=SANDALS'))).toEqual([unpaid.id]);
    expect(ids(await list(`?search=${paid.order_reference.slice(-6).toLowerCase()}`))).toEqual([paid.id]);
    expect(ids(await list('?search=ankara&status=pending_payment'))).toEqual([]);
    expect(ids(await list('?search=nothing-like-this'))).toEqual([]);
    expect(ids(await list(`?search=${otherBuyersOrder.order_reference}`))).toEqual([]);
    // % and _ are matched literally
    expect(ids(await list(`?search=${encodeURIComponent('100%_off')}`))).toEqual([unpaid.id]);
    expect(ids(await list(`?search=${encodeURIComponent('%')}`))).toEqual([unpaid.id]);
    expect(ids(await list(`?search=${encodeURIComponent("'; drop table orders; --")}`))).toEqual([]);
    const all = await list('?search=');
    expect(all.body.data.total).toBe(2);
  });
});
