/**
 * Checkout quote (V1 sprint WF-3, contract C1): what checking out the cart
 * would charge, from the same calculation as the checkout, without
 * reserving or saving anything.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, makeProduct, makeService, lagosDate, paidOrder } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';

describe('checkout quote', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const as = (token: string) => ({
    post: (u: string, body: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body),
  });
  const add = (customerId: number, shop: any, quantity = 1, extra: any = {}) =>
    t.app.get(CartService).addToCart(customerId, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity, ...extra,
    } as any);

  it('quotes per vendor and in total, and the checkout then charges exactly that', async () => {
    const a = await makeProduct(t.sequelize, { price: 10000, stock: 10, weight: 1 });
    const b = await makeProduct(t.sequelize, { price: 2499.99, stock: 10, weight: 7 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, a, 2);
    await add(buyer.customer.id, b, 3);
    const token = await login(t.app, buyer.user.email);
    const sessionsBefore = await m().CheckoutSessionModel.count();
    const reservedBefore = (await m().InventoryModel.findByPk(a.inventory.id)).reserved_quantity;

    const res = await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(res.status).toBe(200);
    const q = res.body.data;
    expect(q).toMatchObject({
      currency: 'NGN', subtotal: '27499.97', tax: '2062.50', shipping: '5000.00',
      customer_fee: '0.00', service_charge: '0.00', total: '34562.47',
    });
    expect(q.orders).toHaveLength(2);
    const qa = q.orders.find((o: any) => o.vendor_id === a.vendor.id);
    expect(qa).toEqual({
      vendor_id: a.vendor.id, vendor_name: a.vendor.business_name, fulfillment_mode: 'delivery',
      subtotal: '20000.00', tax: '1500.00', vat_rate: '0.0750', shipping: '1500.00',
      customer_fee: '0.00', service_charge: '0.00', total: '23000.00',
    });
    for (const k of ['subtotal', 'tax', 'shipping', 'total']) expect(q[k]).toMatch(/^\d+\.\d{2}$/);

    // Nothing written or reserved
    expect(await m().CheckoutSessionModel.count()).toBe(sessionsBefore);
    expect((await m().InventoryModel.findByPk(a.inventory.id)).reserved_quantity).toBe(reservedBefore);
    expect((await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id })).body.data).toEqual(q);

    const checkout = await as(token).post('/orders/checkout/from-cart', {
      idempotency_key: randomUUID(), shipping_address_id: buyer.address.id,
    });
    expect(checkout.status).toBe(201);
    expect(checkout.body.data.checkout_session.total_amount).toBe(q.total);
    expect(t.flutterwave.pages.at(-1)!.amount).toBe(Number(q.total));
    const orders = await m().OrderModel.findAll({ where: { checkout_session_id: checkout.body.data.checkout_session.id } });
    for (const o of q.orders) {
      expect(orders.find((x: any) => x.vendor_id === o.vendor_id).total_amount).toBe(o.total);
    }
  });

  it('needs no address for bookings only', async () => {
    const svc = await makeService(t.sequelize, { price: 5000 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, svc, 1, { booking_date: lagosDate(3), start_time: '11:00' });
    const res = await as(await login(t.app, buyer.user.email)).post('/orders/checkout/quote', {});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: '5375.00', shipping: '0.00', orders: [{ fulfillment_mode: 'appointment' }] });
  });

  it('400 for an empty cart, a missing address, or a line that cannot be sold', async () => {
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);
    const empty = await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toMatch(/empty/);

    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 5 });
    await add(buyer.customer.id, shop);
    const noAddress = await as(token).post('/orders/checkout/quote', {});
    expect(noAddress.status).toBe(400);
    expect(noAddress.body.message).toMatch(/delivery address/);

    await shop.product.update({ status: 'draft' });
    const unavailable = await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(unavailable.status).toBe(400);
    expect(unavailable.body.message).toMatch(/no longer available/);
  });

  it('a store closed after the item went in the cart: quote and checkout 400 (WF-10)', async () => {
    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 5 });
    await shop.store.update({ status: 'active' }); // explicit, whatever the fixture default
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, shop);
    const token = await login(t.app, buyer.user.email);
    expect((await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id })).status).toBe(200);

    for (const status of ['inactive', 'suspended']) {
      await shop.store.update({ status });
      const q = await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
      expect(q.status).toBe(400);
      expect(q.body.message).toMatch(/not accepting orders/);
      const c = await as(token).post('/orders/checkout/from-cart', { idempotency_key: randomUUID(), shipping_address_id: buyer.address.id });
      expect(c.status).toBe(400);
    }
    expect(await m().OrderModel.count({ where: { store_id: shop.store.id } })).toBe(0);
  });

  it('a paid order of a store that then closes is still fulfilled', async () => {
    const { order, shop, orders } = await paidOrder(t, { price: 1000 });
    await shop.store.update({ status: 'inactive' });
    await deliver(orders, order.id);
    await order.reload();
    expect(order.status).toBe('delivered');
  });

  it("refuses another customer's address", async () => {
    const buyer = await makeCustomer(t.sequelize);
    const other = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, await makeProduct(t.sequelize, { price: 1000, stock: 5 }));
    const res = await as(await login(t.app, buyer.user.email)).post('/orders/checkout/quote', { shipping_address_id: other.address.id });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});
