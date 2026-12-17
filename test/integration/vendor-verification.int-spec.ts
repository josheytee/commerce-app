import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';

describe('vendor verification', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;
  let cart: CartService;
  let orders: OrderService;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    cart = t.app.get(CartService);
    orders = t.app.get(OrderService);
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const asAdmin = (req: request.Test) => req.set('Authorization', `Bearer ${adminToken}`);
  const addToCart = (customerId: number, shop: Awaited<ReturnType<typeof makeProduct>>) =>
    cart.addToCart(customerId, {
      product_id: shop.product.id,
      product_variant_id: shop.variant.id,
      store_id: shop.store.id,
      quantity: 1,
    } as any);
  const visible = async (shop: Awaited<ReturnType<typeof makeProduct>>) => {
    const detail = await http().get(`/api/products/${shop.product.id}`);
    const list = await http().get('/api/products?limit=100');
    const listed = JSON.stringify(list.body).includes(shop.product.slug);
    expect(detail.status === 200).toBe(listed);
    return listed;
  };

  it('is for platform admins only', async () => {
    expect((await http().get('/api/admin/vendors')).status).toBe(401);
    const shop = await makeProduct(t.sequelize);
    const vendorToken = await login(t.app, shop.owner.email);
    const res = await http()
      .post(`/api/admin/vendors/${shop.vendor.id}/suspend`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ reason: 'self-service' });
    expect(res.status).toBe(403);
    await shop.vendor.reload();
    expect(shop.vendor.status).toBe('active');
  });

  it("a pending vendor can't sell until verified", async () => {
    const shop = await makeProduct(t.sequelize);
    await shop.vendor.update({ status: 'pending', is_verified: false });
    const buyer = await makeCustomer(t.sequelize);

    expect(await visible(shop)).toBe(false);
    await expect(addToCart(buyer.customer.id, shop)).rejects.toThrow('not available');

    const queue = await asAdmin(http().get('/api/admin/vendors?status=pending'));
    expect(queue.status).toBe(200);
    expect(JSON.stringify(queue.body)).toContain(shop.vendor.slug);

    const verified = await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/verify`)).send({});
    expect(verified.status).toBe(200);
    expect(verified.body.data).toMatchObject({ status: 'active', is_verified: true });

    expect(await visible(shop)).toBe(true);
    await addToCart(buyer.customer.id, shop);

    const history = await asAdmin(http().get(`/api/admin/vendors/${shop.vendor.id}/history`));
    expect(history.body.data[0]).toMatchObject({
      action: 'vendor.verify',
      old_values: { status: 'pending' },
      new_values: { status: 'active' },
    });
  });

  it('rejecting and suspending need a reason and follow the allowed steps', async () => {
    const shop = await makeProduct(t.sequelize);
    await shop.vendor.update({ status: 'pending' });
    const base = `/api/admin/vendors/${shop.vendor.id}`;

    expect((await asAdmin(http().post(`${base}/reject`)).send({})).status).toBe(400);
    const rejected = await asAdmin(http().post(`${base}/reject`)).send({ reason: 'Documents unreadable' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe('rejected');
    // Only active vendors can be suspended.
    expect((await asAdmin(http().post(`${base}/suspend`)).send({ reason: 'x'.repeat(5) })).status).toBe(400);
    expect((await asAdmin(http().post('/api/admin/vendors/999999/verify')).send({})).status).toBe(404);
  });

  it('suspending takes products off sale, including carts already holding them', async () => {
    const shop = await makeProduct(t.sequelize);
    const buyer = await makeCustomer(t.sequelize);
    await addToCart(buyer.customer.id, shop);
    const base = `/api/admin/vendors/${shop.vendor.id}`;

    const suspended = await asAdmin(http().post(`${base}/suspend`)).send({ reason: 'Counterfeit reports' });
    expect(suspended.status).toBe(200);
    expect(await visible(shop)).toBe(false);
    await expect(
      orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID()),
    ).rejects.toThrow('not accepting orders');

    expect((await asAdmin(http().post(`${base}/reinstate`)).send({})).status).toBe(200);
    expect(await visible(shop)).toBe(true);
    const ok = await orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    expect(ok.orders).toHaveLength(1);

    const history = await asAdmin(http().get(`${base}/history`));
    expect(history.body.data.map((h: any) => h.action)).toEqual(['vendor.reinstate', 'vendor.suspend']);
    expect(history.body.data[1].new_values.reason).toBe('Counterfeit reports');
  });
});
