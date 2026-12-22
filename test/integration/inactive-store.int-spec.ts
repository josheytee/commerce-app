/**
 * WF-10: a store the vendor switched off ("Closed for now", status
 * 'inactive') doesn't sell: its products leave listings, product pages and
 * the cart, its services can't be booked, and the vendor page doesn't list
 * it. Switching it back on restores everything. Paid orders are still
 * fulfilled.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeProduct, makeService, paidOrder } from './fixtures';

describe('inactive stores do not sell', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  type Shop = Awaited<ReturnType<typeof makeProduct>>;
  const state = async (shop: Shop, buyerToken: string) => {
    const list = await http().get('/api/v1/products').query({ limit: 100 });
    const byStore = await http().get('/api/v1/products').query({ limit: 100, storeId: shop.store.id });
    const detail = await http().get(`/api/v1/products/${shop.product.id}`);
    const profile = await http().get(`/api/v1/vendors/slug/${shop.vendor.slug}`);
    const directory = await http().get('/api/v1/vendors').query({ limit: 100 });
    const cart = await http().post('/api/v1/cart').set(auth(buyerToken)).send({
      product_id: shop.product.id,
      product_variant_id: shop.variant.id,
      store_id: shop.store.id,
      quantity: 1,
    });
    const dirVendor = (directory.body.data ?? []).find((v: any) => v.id === shop.vendor.id);
    return {
      listed: JSON.stringify(list.body).includes(shop.product.slug),
      listedByStore: JSON.stringify(byStore.body).includes(shop.product.slug),
      detail: detail.status,
      storeOnProfile: JSON.stringify(profile.body).includes(shop.store.slug),
      storeInDirectory: JSON.stringify(dirVendor ?? {}).includes(shop.store.slug),
      cart: cart.status,
    };
  };

  it('hides and refuses an inactive store, and reactivating restores it', async () => {
    const shop = await makeProduct(t.sequelize);
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);

    expect(await state(shop, token)).toEqual({
      listed: true, listedByStore: true, detail: 200, storeOnProfile: true, storeInDirectory: true, cart: 201,
    });

    await shop.store.update({ status: 'inactive' });
    expect(await state(shop, token)).toEqual({
      listed: false, listedByStore: false, detail: 404, storeOnProfile: false, storeInDirectory: false, cart: 400,
    });
    // Shop Admin tells the vendor why its links don't open
    const owner = await login(t.app, shop.owner.email);
    const mine = await http().get(`/api/v1/vendors/${shop.vendor.id}/products`).set(auth(owner));
    const link = mine.body.data.find((p: any) => p.id === shop.product.id).public_link;
    expect(link).toMatchObject({ is_public: false, reason: 'You closed its store for now.' });
    const stores = await http().get(`/api/v1/vendors/${shop.vendor.id}/stores`).set(auth(owner));
    expect(stores.body.data.find((x: any) => x.id === shop.store.id).public_link.is_public).toBe(false);

    await shop.store.update({ status: 'active' });
    const back = await state(shop, token);
    expect(back).toMatchObject({ listed: true, listedByStore: true, detail: 200, storeOnProfile: true, storeInDirectory: true });
    expect([200, 201]).toContain(back.cart);
  });

  it("an inactive store's services can't be booked; reactivating restores them", async () => {
    const shop = await makeService(t.sequelize);
    const slots = () => http().get(`/api/v1/stores/${shop.store.id}/services/${shop.variant.id}/slots?date=${lagosDate(2)}`);
    const hours = () => http().get(`/api/v1/stores/${shop.store.id}/hours`);
    expect((await slots()).status).toBe(200);

    await shop.store.update({ status: 'inactive' });
    expect((await slots()).status).toBe(404);
    expect((await hours()).status).toBe(404);

    await shop.store.update({ status: 'active' });
    expect((await slots()).status).toBe(200);
    expect((await hours()).status).toBe(200);
  });

  it('paid orders of a store switched off are still fulfilled', async () => {
    const { shop, order, orders } = await paidOrder(t);
    await shop.store.update({ status: 'inactive' });
    await orders.fulfillOrder(order.id);
    await orders.shipOrder(order.id, 'TRK-1', 'GIG');
    const shipped = await (t.sequelize.models as any).OrderModel.findByPk(order.id);
    expect(['shipped', 'out_for_delivery']).toContain(shipped.status);
  });
});
