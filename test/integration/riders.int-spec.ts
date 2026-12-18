import * as request from 'supertest';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, paidOrder } from './fixtures';

describe('riders and dispatch', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let admin: string;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const a = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(a.user.id);
    admin = await login(t.app, a.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const as = (token: string) => ({
    get: (u: string) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
    post: (u: string, b: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    put: (u: string, b: any = {}) => http().put(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    patch: (u: string, b: any = {}) => http().patch(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    del: (u: string) => http().delete(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
  });
  async function riderAccount() {
    const c = await makeCustomer(t.sequelize);
    return { user: c.user, token: await login(t.app, c.user.email) };
  }
  async function codeFor(email: string) {
    await t.app.get(NotificationService).sweep();
    const hit = t.mail.to(email).map((x) => x.text.match(/handover code: (\d{6})/)).filter(Boolean).at(-1);
    return hit![1];
  }

  it('vendor riders: owner adds, dispatches, rider picks up and delivers with the code', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();

    expect((await owner.post(`/vendors/${v}/riders`, { email: 'nobody@example.test' })).status).toBe(404);
    const created = await owner.post(`/vendors/${v}/riders`, { email: r.user.email, phone: '+2348011111111' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ vendor_id: v, fleet: 'vendor', is_active: true });
    expect((await owner.post(`/vendors/${v}/riders`, { email: r.user.email })).status).toBe(409);
    const riderId = created.body.data.id;

    // Not a rider of this vendor: another vendor can't use them.
    const other = await paidOrder(t);
    const otherOwner = as(await login(t.app, other.shop.owner.email));
    expect((await otherOwner.put(`/vendors/${other.shop.vendor.id}/orders/${other.order.id}/rider`, { rider_id: riderId })).status).toBe(404);
    // Nor reach this vendor's order.
    expect((await otherOwner.put(`/vendors/${other.shop.vendor.id}/orders/${p.order.id}/rider`, { rider_id: riderId })).status).toBe(404);

    const assigned = await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: riderId });
    expect(assigned.status).toBe(200);
    expect(assigned.body.data.rider).toMatchObject({ id: riderId });
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(r.user.email).map((x) => x.subject)).toContainEqual(expect.stringContaining('New delivery'));

    const rider = as(r.token);
    const list = await rider.get('/rider/deliveries');
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ order_id: p.order.id, status: 'confirmed' });
    expect(list.body.data[0].dropoff.address).toBeTruthy();
    expect(JSON.stringify(list.body.data)).not.toMatch(/total_amount|unit_price/);

    // The store reads the pickup code to the rider at the counter
    const pickupCode = assigned.body.data.pickup_code;
    expect(pickupCode).toMatch(/^\d{6}$/);
    expect(JSON.stringify(list.body.data)).not.toContain(pickupCode);
    expect((await rider.post(`/rider/deliveries/${p.order.id}/pickup`, { code: pickupCode })).status).toBe(200);
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('out_for_delivery');
    expect((await rider.get('/rider/me')).body.data.status).toBe('busy');
    expect((await rider.patch('/rider/me/status', { status: 'offline' })).status).toBe(409);
    expect((await rider.patch('/rider/me/location', { lat: 6.5, lng: 3.4 })).status).toBe(200);

    const code = await codeFor(p.buyer.user.email);
    expect((await rider.post(`/rider/deliveries/${p.order.id}/deliver`, { code: code === '999999' ? '111111' : '999999' })).status).toBe(400);
    const done = await rider.post(`/rider/deliveries/${p.order.id}/deliver`, { code });
    expect(done.status).toBe(200);
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('delivered');
    expect((await rider.get('/rider/me')).body.data.status).toBe('available');
    expect((await rider.get('/rider/deliveries')).body.data).toHaveLength(0);

    // Another rider can't act on this delivery.
    const stranger = await riderAccount();
    await owner.post(`/vendors/${v}/riders`, { email: stranger.user.email });
    expect((await as(stranger.token).post(`/rider/deliveries/${p.order.id}/pickup`, { code: '123456' })).status).toBe(404);
    // Non-riders get 403.
    expect((await as((await riderAccount()).token).get('/rider/deliveries')).status).toBe(403);
  });

  it('platform riders: vendor requests, admin assigns from the queue', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();
    const platform = await as(admin).post('/admin/riders', { email: r.user.email });
    expect(platform.body.data.fleet).toBe('platform');

    // Vendors can't pick platform riders themselves.
    expect((await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: platform.body.data.id })).status).toBe(404);
    expect((await owner.post(`/vendors/${v}/orders/${p.order.id}/request-rider`)).status).toBe(201);
    const queue = await as(admin).get('/admin/deliveries?state=requested');
    expect(queue.body.data.map((x: any) => x.order_id)).toContain(p.order.id);

    expect((await as(admin).put(`/admin/orders/${p.order.id}/rider`, { rider_id: platform.body.data.id })).status).toBe(200);
    expect((await as(admin).get('/admin/deliveries?state=requested')).body.data.map((x: any) => x.order_id)).not.toContain(p.order.id);
    const view = await owner.get(`/vendors/${v}/orders/${p.order.id}/delivery`);
    expect(view.body.data.rider).toMatchObject({ fleet: 'platform' });

    // Can't switch off a rider with a live delivery; unassign first.
    expect((await as(admin).patch(`/admin/riders/${platform.body.data.id}`, { is_active: false })).status).toBe(409);
    expect((await as(admin).del(`/admin/orders/${p.order.id}/rider`)).status).toBe(200);
    expect((await as(admin).patch(`/admin/riders/${platform.body.data.id}`, { is_active: false })).status).toBe(200);
    expect((await as(r.token).get('/rider/me')).status).toBe(403);
  });

  it('staff need order:update to dispatch; only owners manage riders', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();
    const rid = (await owner.post(`/vendors/${v}/riders`, { email: r.user.email })).body.data.id;

    const viewer = as(await login(t.app, (await makeMember(t.sequelize, v, ['finance:view'])).email));
    const dispatcher = as(await login(t.app, (await makeMember(t.sequelize, v, ['order:update'])).email));
    expect((await viewer.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid })).status).toBe(403);
    expect((await dispatcher.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid })).status).toBe(200);
    expect((await dispatcher.post(`/vendors/${v}/riders`, { email: (await riderAccount()).user.email })).status).toBe(403);
  });

  it('an order with a rider is not also sent with a courier', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();
    const rid = (await owner.post(`/vendors/${v}/riders`, { email: r.user.email })).body.data.id;
    expect((await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid })).status).toBe(200);
    expect((await owner.patch(`/vendors/${v}/orders/${p.order.id}/fulfill`)).status).toBe(200);

    const ship = { tracking_number: 'TRK-1', carrier: 'GIG' };
    const refused = await owner.patch(`/vendors/${v}/orders/${p.order.id}/ship`, ship);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/rider is assigned/);
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('processing');

    expect((await owner.del(`/vendors/${v}/orders/${p.order.id}/rider`)).status).toBe(200);
    expect((await owner.patch(`/vendors/${v}/orders/${p.order.id}/ship`, ship)).status).toBe(200);
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('out_for_delivery');
  });

  it('pickup at the store: packed, then the rider enters the store code (or the store confirms the handover)', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();
    const rid = (await owner.post(`/vendors/${v}/riders`, { email: r.user.email })).body.data.id;
    const board = async (state: string) =>
      (await owner.get(`/vendors/${v}/deliveries?state=${state}`)).body.data.map((x: any) => x.order_id);

    expect(await board('to_dispatch')).toContain(p.order.id);
    // "Ready for pickup" is for customers collecting; a delivery order is packed for the rider instead
    expect((await owner.patch(`/vendors/${v}/orders/${p.order.id}/status`, { status: 'ready_for_pickup' })).status).toBe(400);

    const packed = await owner.post(`/vendors/${v}/orders/${p.order.id}/ready-for-rider`);
    expect(packed.status).toBe(200);
    expect(packed.body.data.ready_at).toBeTruthy();
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('processing');
    // Packed twice is fine
    expect((await owner.post(`/vendors/${v}/orders/${p.order.id}/ready-for-rider`)).status).toBe(200);
    // No rider yet: nothing to hand over
    expect((await owner.post(`/vendors/${v}/orders/${p.order.id}/handed-to-rider`)).status).toBe(400);

    const first = (await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid })).body.data;
    expect(await board('awaiting_pickup')).toContain(p.order.id);
    expect(await board('to_dispatch')).not.toContain(p.order.id);
    const rider = as(r.token);
    const mine = (await rider.get('/rider/deliveries')).body.data[0];
    expect(mine).toMatchObject({ order_id: p.order.id, ready: true, picked_up_at: null });
    expect(JSON.stringify(mine)).not.toContain(first.pickup_code);

    // Reassigning issues a new code; the old one stops working. The removed rider is told.
    const r2 = await riderAccount();
    const rid2 = (await owner.post(`/vendors/${v}/riders`, { email: r2.user.email })).body.data.id;
    const second = (await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid2 })).body.data;
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(r.user.email).map((x) => x.subject)).toContainEqual(expect.stringContaining('Delivery removed'));
    expect((await rider.post(`/rider/deliveries/${p.order.id}/pickup`, { code: first.pickup_code })).status).toBe(404);
    const rider2 = as(r2.token);
    const wrong = second.pickup_code === '000000' ? '111111' : '000000';
    expect((await rider2.post(`/rider/deliveries/${p.order.id}/pickup`, { code: 'abc' })).status).toBe(400);
    for (let i = 0; i < 5; i++) {
      expect((await rider2.post(`/rider/deliveries/${p.order.id}/pickup`, { code: wrong })).status).toBe(400);
    }
    // Locked after five wrong codes, even with the right one: the store confirms instead
    expect((await rider2.post(`/rider/deliveries/${p.order.id}/pickup`, { code: second.pickup_code })).status).toBe(403);
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('processing');

    const handed = await owner.post(`/vendors/${v}/orders/${p.order.id}/handed-to-rider`);
    expect(handed.status).toBe(200);
    expect(handed.body.data).toMatchObject({ picked_up_by: 'vendor', pickup_code: null });
    expect(handed.body.data.picked_up_at).toBeTruthy();
    expect((await m().OrderModel.findByPk(p.order.id)).status).toBe('out_for_delivery');
    expect(await board('out_for_delivery')).toContain(p.order.id);
    expect((await rider2.get('/rider/me')).body.data.status).toBe('busy');
    // The customer got their delivery code; the rider can't pick it up twice
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(p.buyer.user.email).some((x) => /handover code: \d{6}/.test(x.text))).toBe(true);
    expect((await owner.post(`/vendors/${v}/orders/${p.order.id}/handed-to-rider`)).status).toBe(400);
    // Another vendor can't touch it
    const other = await paidOrder(t);
    const otherOwner = as(await login(t.app, other.shop.owner.email));
    expect((await otherOwner.post(`/vendors/${other.shop.vendor.id}/orders/${p.order.id}/ready-for-rider`)).status).toBe(404);
    expect((await otherOwner.get(`/vendors/${other.shop.vendor.id}/deliveries?state=out_for_delivery`)).body.data.map((x: any) => x.order_id)).not.toContain(p.order.id);
  });

  it('the rider is told when their parcel is packed; admins can check who they are', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = as(await login(t.app, p.shop.owner.email));
    const r = await riderAccount();
    const rid = (await owner.post(`/vendors/${v}/riders`, { email: r.user.email })).body.data.id;
    await owner.put(`/vendors/${v}/orders/${p.order.id}/rider`, { rider_id: rid });
    await owner.post(`/vendors/${v}/orders/${p.order.id}/ready-for-rider`);
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(r.user.email).map((x) => x.subject)).toContainEqual(expect.stringContaining('Ready for collection'));

    const me = await as(admin).get('/admin/me');
    expect(me.status).toBe(200);
    expect(me.body.data.id).toBeTruthy();
    expect((await as(r.token).get('/admin/me')).status).toBe(403);
  });
});
