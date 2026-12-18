import * as request from 'supertest';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { startTestApp, TestApp } from './app';
import { login, makeMember, makeProduct, paidOrder } from './fixtures';

describe('vendor order screens: staff permissions', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  async function setup() {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const staff = async (perms: string[]) => login(t.app, (await makeMember(t.sequelize, v, perms)).email);
    const call = (token: string, method: 'get' | 'patch', path = '', body: any = {}) => {
      const req = (http() as any)[method](`/api/v1/vendors/${v}/orders${path}`).set('Authorization', `Bearer ${token}`);
      return method === 'get' ? req : req.send(body);
    };
    return { ...p, v, staff, call };
  }

  it('order:view reads; it cannot change anything', async () => {
    const s = await setup();
    const viewer = await s.staff(['order:view']);
    expect((await s.call(viewer, 'get')).status).toBe(200);
    expect((await s.call(viewer, 'get', `/${s.order.id}`)).status).toBe(200);
    expect((await s.call(viewer, 'get', '/stats')).status).toBe(200);
    expect((await s.call(viewer, 'get', `/${s.order.id}/items`)).status).toBe(200);
    expect((await s.call(viewer, 'patch', `/${s.order.id}/fulfill`)).status).toBe(403);
    expect((await s.call(viewer, 'patch', `/${s.order.id}/cancel`)).status).toBe(403);

    const noPerms = await s.staff([]);
    expect((await s.call(noPerms, 'get', `/${s.order.id}`)).status).toBe(403);
  });

  it('order:update processes, ships and hands over; cancelling needs order:cancel', async () => {
    const s = await setup();
    const worker = await s.staff(['order:view', 'order:update']);
    expect((await s.call(worker, 'patch', `/${s.order.id}/fulfill`)).status).toBe(200);
    expect((await s.call(worker, 'patch', `/${s.order.id}/status`, { status: 'cancelled' })).status).toBe(400);
    expect((await s.call(worker, 'patch', `/${s.order.id}/cancel`, { reason: 'x' })).status).toBe(403);
    expect((await s.call(worker, 'patch', `/${s.order.id}/ship`, { tracking_number: 'T1', carrier: 'GIG' })).status).toBe(200);

    await t.app.get(NotificationService).sweep();
    const code = t.mail.to(s.buyer.user.email).map((x) => x.text.match(/handover code: (\d{6})/)).find(Boolean)![1];
    const delivered = await s.call(worker, 'patch', `/${s.order.id}/deliver`, { code });
    expect(delivered.status).toBe(200);
    const history = await m().OrderStatusHistoryModel.findOne({ where: { order_id: s.order.id, status: 'delivered' } });
    expect(history).toBeTruthy();

    const other = await setup();
    const canceller = await other.staff(['order:cancel']);
    expect((await other.call(canceller, 'patch', `/${other.order.id}/cancel`, { reason: 'Out of stock' })).status).toBe(200);
    expect(await m().RefundModel.count({ where: { order_id: other.order.id } })).toBe(1);
  });

  it('the owner keeps full access; other vendors and their staff get 404', async () => {
    const s = await setup();
    const owner = await login(t.app, s.shop.owner.email);
    expect((await s.call(owner, 'get', `/${s.order.id}`)).status).toBe(200);
    expect((await s.call(owner, 'patch', `/${s.order.id}/fulfill`)).status).toBe(200);
    expect((await s.call(owner, 'patch', `/${s.order.id}/cancel`, { reason: 'Out of stock' })).status).toBe(200);

    const elsewhere = await makeProduct(t.sequelize);
    const outsider = await login(t.app, (await makeMember(t.sequelize, elsewhere.vendor.id, ['order:view', 'order:update'])).email);
    expect((await s.call(outsider, 'get', `/${s.order.id}`)).status).toBe(404);
    // Their own vendor's path, someone else's order.
    const res = await http().get(`/api/v1/vendors/${elsewhere.vendor.id}/orders/${s.order.id}`).set('Authorization', `Bearer ${outsider}`);
    expect(res.status).toBe(404);
  });
});
