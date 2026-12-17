import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeMember, makeService } from './fixtures';

describe('service bookings: availability and holds', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  const day = lagosDate(3);

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const slots = async (shop: any, date = day) => {
    const res = await http().get(`/api/v1/stores/${shop.store.id}/services/${shop.variant.id}/slots?date=${date}`);
    return res;
  };
  async function customer() {
    const c = await makeCustomer(t.sequelize);
    const token = await login(t.app, c.user.email);
    const add = (shop: any, start_time: string, date = day) =>
      http().post('/api/v1/cart').set('Authorization', `Bearer ${token}`).send({
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
        booking_date: date, start_time,
      });
    return { ...c, token, add };
  }

  it('lists slots from the store hours, duration and capacity', async () => {
    const shop = await makeService(t.sequelize, { duration: 60, capacity: 2 });
    const res = await slots(shop);
    expect(res.status).toBe(200);
    expect(res.body.data.duration_minutes).toBe(60);
    expect(res.body.data.slots.map((s: any) => s.start_time)).toEqual(
      ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'],
    );
    expect(res.body.data.slots[0]).toMatchObject({ end_time: '10:00', available: 2 });

    expect((await slots(shop, lagosDate(-1))).body.data.slots).toEqual([]);
    expect((await slots(shop, lagosDate(400))).body.data.slots).toEqual([]);
    expect((await slots(shop, '2027-02-30')).status).toBe(400);
  });

  it('holds a slot in the cart; capacity is respected; removing frees it', async () => {
    const shop = await makeService(t.sequelize, { capacity: 1 });
    const a = await customer();
    const b = await customer();

    expect((await a.add(shop, '10:30')).status).toBe(400); // not a slot start
    const added = await a.add(shop, '10:00');
    expect(added.status).toBe(201);
    expect((await slots(shop)).body.data.slots.map((s: any) => s.start_time)).not.toContain('10:00');
    expect((await b.add(shop, '10:00')).status).toBe(409);
    expect((await a.add(shop, '11:00')).status).toBe(409); // already in the cart

    const booking = await m().ServiceBookingModel.findOne({ where: { customer_id: a.customer.id } });
    expect(booking).toMatchObject({ status: 'held', start_time: '10:00:00', end_time: '11:00:00' });

    const item = await m().CartItemModel.findOne({ where: { service_booking_id: booking.id } });
    expect(item.item_type).toBe('service');
    const cart = await http().get('/api/v1/cart').set('Authorization', `Bearer ${a.token}`);
    expect(cart.body.data.items[0].service_booking).toMatchObject({ booking_date: day, start_time: '10:00:00', status: 'held' });
    expect((await http().delete(`/api/v1/cart/items/${item.id}`).set('Authorization', `Bearer ${a.token}`)).status).toBeLessThan(300);
    await booking.reload();
    expect(booking.status).toBe('cancelled');
    expect((await b.add(shop, '10:00')).status).toBe(201);
  });

  it('an expired hold frees the slot and cannot be checked out', async () => {
    const shop = await makeService(t.sequelize, { capacity: 1 });
    const a = await customer();
    await a.add(shop, '14:00');
    await m().ServiceBookingModel.update({ held_until: new Date(Date.now() - 1000) }, { where: { customer_id: a.customer.id } });
    expect((await slots(shop)).body.data.slots.map((s: any) => s.start_time)).toContain('14:00');

    const { OrderService } = await import('src/modules/vendor/orders/order.service');
    await expect(
      t.app.get(OrderService).createCheckoutFromCart(a.customer.id, a.address.id, require('crypto').randomUUID()),
    ).rejects.toThrow(/pick a time again/);
  });

  it('closures and hours changes; only store managers change them', async () => {
    const shop = await makeService(t.sequelize);
    const owner = await login(t.app, shop.owner.email);
    const put = (token: string, body: any) =>
      http().put(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/hours`).set('Authorization', `Bearer ${token}`).send(body);

    expect((await put(owner, { hours: [{ weekday: 1, opens_at: '09:00', closes_at: '12:00' }, { weekday: 1, opens_at: '11:00', closes_at: '13:00' }] })).status).toBe(400);
    const everyDay = [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [
      { weekday, opens_at: '09:00', closes_at: '11:00' },
      { weekday, opens_at: '14:00', closes_at: '15:30' },
    ]);
    expect((await put(owner, { hours: everyDay })).status).toBe(200);
    expect((await slots(shop)).body.data.slots.map((s: any) => s.start_time)).toEqual(['09:00', '10:00', '14:00']);

    const closed = await http().post(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/closures`)
      .set('Authorization', `Bearer ${owner}`).send({ date: day, reason: 'Holiday' });
    expect(closed.status).toBe(201);
    expect((await slots(shop)).body.data.slots).toEqual([]);
    expect((await http().get(`/api/v1/stores/${shop.store.id}/hours`)).body.data.closures).toEqual([{ date: day, reason: 'Holiday' }]);

    const viewer = await login(t.app, (await makeMember(t.sequelize, shop.vendor.id, ['store:view'])).email);
    expect((await put(viewer, { hours: everyDay })).status).toBe(403);
    const other = await makeService(t.sequelize);
    const otherOwner = await login(t.app, other.owner.email);
    expect((await http().put(`/api/v1/vendors/${other.vendor.id}/stores/${shop.store.id}/hours`).set('Authorization', `Bearer ${otherOwner}`).send({ hours: everyDay })).status).toBe(404);

    const cfg = await http().patch(`/api/v1/vendors/${shop.vendor.id}/services/${shop.variant.id}`)
      .set('Authorization', `Bearer ${owner}`).send({ duration_minutes: 30, capacity: 3 });
    expect(cfg.status).toBe(200);
    expect((await slots(shop, lagosDate(4))).body.data.slots[0]).toMatchObject({ start_time: '09:00', end_time: '09:30', available: 3 });
  });

  it('vendors create a service product, then set its duration', async () => {
    const shop = await makeService(t.sequelize);
    const owner = await login(t.app, shop.owner.email);
    const u = Date.now();
    const created = await http().post(`/api/v1/vendors/${shop.vendor.id}/products`).set('Authorization', `Bearer ${owner}`).send({
      name: `Haircut ${u}`, slug: `haircut-${u}`, base_price: 5000, store_id: shop.store.id, product_type: 'service',
      variants: [{ sku: `HC-${u}`, price: 5000 }],
    });
    expect(created.status).toBe(201);
    const product = await m().ProductModel.findOne({ where: { slug: `haircut-${u}` } });
    expect(product.product_type).toBe('service');
    const variant = await m().ProductVariantModel.findOne({ where: { product_id: product.id } });
    const cfg = await http().patch(`/api/v1/vendors/${shop.vendor.id}/services/${variant.id}`)
      .set('Authorization', `Bearer ${owner}`).send({ duration_minutes: 45, capacity: 1 });
    expect(cfg.status).toBe(200);
  });

  it('hides services that are not published', async () => {
    const shop = await makeService(t.sequelize);
    await shop.product.update({ status: 'draft' });
    expect((await slots(shop)).status).toBe(404);
  });
});
