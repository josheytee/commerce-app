import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, paidOrder } from './fixtures';

describe('vendor ledger', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;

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
    delete process.env.PAYOUT_HOLD_DAYS;
    await t?.close();
  });

  const balanceOf = async (vendorId: number, token: string) => {
    const res = await http().get(`/api/v1/vendors/${vendorId}/balance`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    return res.body.data;
  };

  it('credits the vendor share on delivery, held for the hold period', async () => {
    const { shop, order, orders } = await paidOrder(t, { price: 10000, quantity: 2 });
    const token = await login(t.app, shop.owner.email);
    // Paid but not delivered: nothing owed yet.
    expect(await balanceOf(shop.vendor.id, token)).toMatchObject({ available: '0.00', pending: '0.00' });

    await deliver(orders, order.id);
    await order.reload();
    const total = Number(order.total_amount);
    const expected = (total - Number(order.platform_fee)).toFixed(2);
    expect(Number(order.platform_fee)).toBe(2000); // 10% of the 20,000 item subtotal
    expect(await balanceOf(shop.vendor.id, token)).toMatchObject({
      available: '0.00', pending: expected, total: expected, commission_rate: 0.1, hold_days: 7,
    });

    // Completing a delivered order doesn't credit it twice.
    await orders.completeOrder(order.id, { by: 'system', actorId: null });
    const entries = await http().get(`/api/v1/vendors/${shop.vendor.id}/ledger`).set('Authorization', `Bearer ${token}`);
    expect(entries.body.data).toHaveLength(1);
    expect(entries.body.data[0]).toMatchObject({ type: 'sale', amount: expected, order_id: order.id });
  });

  it('becomes available after the hold; pickup orders count on completion', async () => {
    process.env.PAYOUT_HOLD_DAYS = '0';
    try {
      const { shop, order, orders } = await paidOrder(t, { price: 5000 });
      await order.update({ fulfillment_mode: 'pickup' }); // the customer collects it
      await orders.markReadyForPickup(order.id);
      await orders.completeOrder(order.id, { by: 'customer', actorId: null });
      await order.reload();
      const token = await login(t.app, shop.owner.email);
      const net = (Number(order.total_amount) - Number(order.platform_fee)).toFixed(2);
      expect(await balanceOf(shop.vendor.id, token)).toMatchObject({ available: net, pending: '0.00' });
    } finally {
      delete process.env.PAYOUT_HOLD_DAYS;
    }
  });

  it('is private to the vendor; admins can see it and adjust it', async () => {
    const { shop, order, orders } = await paidOrder(t);
    await deliver(orders, order.id);
    const stranger = await login(t.app, (await paidOrder(t)).shop.owner.email);
    expect([403, 404]).toContain((await http().get(`/api/v1/vendors/${shop.vendor.id}/balance`).set('Authorization', `Bearer ${stranger}`)).status);
    expect((await http().get(`/api/v1/vendors/${shop.vendor.id}/balance`)).status).toBe(401);

    const adj = await http()
      .post(`/api/v1/admin/vendors/${shop.vendor.id}/ledger-adjustments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amount: -250.5, description: 'Courier damage claim' });
    expect(adj.status).toBe(201);
    expect(adj.body.data.available).toBe('-250.50');
    const audit = await (t.sequelize.models as any).AuditLogModel.findOne({ where: { action: 'vendor.ledger_adjustment', entity_id: shop.vendor.id } });
    expect(audit).toBeTruthy();

    const vendorToken = await login(t.app, shop.owner.email);
    expect((await http().post(`/api/v1/admin/vendors/${shop.vendor.id}/ledger-adjustments`)
      .set('Authorization', `Bearer ${vendorToken}`).send({ amount: 1e6, description: 'free money' })).status).toBe(403);
  });
});
