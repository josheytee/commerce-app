import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct, PASSWORD } from './fixtures';

/** A vendor's API client only sees and sells that vendor's catalogue. */
describe('vendor-scoped API clients', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let a: Awaited<ReturnType<typeof makeProduct>>;
  let b: Awaited<ReturnType<typeof makeProduct>>;
  let keyA: string;
  let keyB: string;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    a = await makeProduct(t.sequelize, { stock: 20 });
    b = await makeProduct(t.sequelize, { stock: 20 });
    const create = async (shop: typeof a) => {
      const token = await login(t.app, shop.owner.email);
      const res = await http()
        .post(`/api/v1/vendors/${shop.vendor.id}/api-clients`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Own storefront' });
      return res.body.data.publishable_key as string;
    };
    keyA = await create(a);
    keyB = await create(b);
  });
  afterAll(async () => t?.close());

  const asA = (req: request.Test) => req.set('X-Client-Key', keyA);
  const slugs = (res: any) => JSON.stringify(res.body);

  it('lists and shows only its own vendor and products', async () => {
    const products = await asA(http().get('/api/v1/products?limit=100'));
    expect(products.status).toBe(200);
    expect(slugs(products)).toContain(a.product.slug);
    expect(slugs(products)).not.toContain(b.product.slug);
    expect((await asA(http().get(`/api/v1/products/${b.product.id}`))).status).toBe(404);
    expect((await asA(http().get(`/api/v1/products/${a.product.id}`))).status).toBe(200);

    const vendors = await asA(http().get('/api/v1/vendors?limit=100'));
    expect(slugs(vendors)).toContain(a.vendor.slug);
    expect(slugs(vendors)).not.toContain(b.vendor.slug);
    expect((await asA(http().get(`/api/v1/vendors/${b.vendor.id}`))).status).toBe(404);

    // Without a key (platform), both are visible.
    const all = await http().get('/api/v1/products?limit=100');
    expect(slugs(all)).toContain(a.product.slug);
    expect(slugs(all)).toContain(b.product.slug);
  });

  async function signIn(email: string, key?: string) {
    const req = http().post('/api/v1/auth/login').send({ email, password: PASSWORD });
    const res = await (key ? req.set('X-Client-Key', key) : req);
    expect(res.status).toBe(200);
    return res.body.data as { access_token: string; refresh_token: string };
  }

  it("sells only its own vendor's products", async () => {
    const buyer = await makeCustomer(t.sequelize);
    const { access_token } = await signIn(buyer.user.email, keyA);
    const add = (shop: typeof a) =>
      asA(http().post('/api/v1/cart'))
        .set('Authorization', `Bearer ${access_token}`)
        .send({ product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1 });

    expect((await add(b)).status).toBe(400);
    expect((await add(a)).status).toBeLessThan(300);

    const checkout = await asA(http().post('/api/v1/orders/checkout/from-cart'))
      .set('Authorization', `Bearer ${access_token}`)
      .send({ shipping_address_id: buyer.address.id, idempotency_key: randomUUID() });
    expect(checkout.status).toBe(201);
    expect(checkout.body.data.orders.map((o: any) => o.vendor_id)).toEqual([a.vendor.id]);
  });

  it("refuses checkout of another vendor's items already in the cart", async () => {
    const buyer = await makeCustomer(t.sequelize);
    // Added through the platform storefront…
    const { access_token: platformToken } = await signIn(buyer.user.email);
    expect(
      (await http().post('/api/v1/cart').set('Authorization', `Bearer ${platformToken}`)
        .send({ product_id: b.product.id, product_variant_id: b.variant.id, store_id: b.store.id, quantity: 1 })).status,
    ).toBeLessThan(300);
    // …then checked out through vendor A's storefront.
    const { access_token } = await signIn(buyer.user.email, keyA);
    const checkout = await asA(http().post('/api/v1/orders/checkout/from-cart'))
      .set('Authorization', `Bearer ${access_token}`)
      .send({ shipping_address_id: buyer.address.id, idempotency_key: randomUUID() });
    expect(checkout.status).toBe(400);
  });

  it('a sign-in through a vendor storefront works only there, and vice versa', async () => {
    const buyer = await makeCustomer(t.sequelize);
    const viaA = await signIn(buyer.user.email, keyA);
    const me = (token: string, key?: string) => {
      const req = http().get('/api/v1/auth/profile').set('Authorization', `Bearer ${token}`);
      return key ? req.set('X-Client-Key', key) : req;
    };
    expect((await me(viaA.access_token, keyA)).status).toBe(200);
    expect((await me(viaA.access_token)).status).toBe(401);
    expect((await me(viaA.access_token, keyB)).status).toBe(401);

    const viaPlatform = await signIn(buyer.user.email);
    expect((await me(viaPlatform.access_token)).status).toBe(200);
    expect((await me(viaPlatform.access_token, keyA)).status).toBe(401);

    const refreshElsewhere = await http().post('/api/v1/auth/refresh').send({ refresh_token: viaA.refresh_token });
    expect(refreshElsewhere.status).toBe(401);
    const refreshed = await asA(http().post('/api/v1/auth/refresh')).send({ refresh_token: viaA.refresh_token });
    expect(refreshed.status).toBe(200);
  });

  it("shows a customer only that vendor's orders", async () => {
    const buyer = await makeCustomer(t.sequelize);
    const order = async (shop: typeof a, key?: string) => {
      const { access_token } = await signIn(buyer.user.email, key);
      const withKey = (req: request.Test) => (key ? req.set('X-Client-Key', key) : req);
      await withKey(http().post('/api/v1/cart')).set('Authorization', `Bearer ${access_token}`)
        .send({ product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1 });
      const res = await withKey(http().post('/api/v1/orders/checkout/from-cart'))
        .set('Authorization', `Bearer ${access_token}`)
        .send({ shipping_address_id: buyer.address.id, idempotency_key: randomUUID() });
      expect(res.status).toBe(201);
      return { orderId: res.body.data.orders[0].id as number, token: access_token };
    };
    const atA = await order(a, keyA);
    const atB = await order(b);

    const list = await asA(http().get('/api/v1/orders')).set('Authorization', `Bearer ${atA.token}`);
    expect(list.status).toBe(200);
    const ids = JSON.stringify(list.body);
    expect(ids).toContain(`"id":${atA.orderId}`);
    expect(ids).not.toContain(`"id":${atB.orderId}`);
    expect(
      (await asA(http().get(`/api/v1/orders/${atB.orderId}`)).set('Authorization', `Bearer ${atA.token}`)).status,
    ).toBe(404);
    expect(
      (await asA(http().get(`/api/v1/orders/${atB.orderId}/tracking`)).set('Authorization', `Bearer ${atA.token}`)).status,
    ).toBe(404);
  });
});
