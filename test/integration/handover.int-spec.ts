import * as request from 'supertest';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { DeliveryConfirmService } from 'src/modules/vendor/orders/delivery-confirm.service';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, paidOrder } from './fixtures';

describe('handover codes', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  /** The latest handover code emailed to this address. */
  async function codeFor(email: string): Promise<string> {
    await t.app.get(NotificationService).sweep();
    const texts = t.mail.to(email).map((x) => x.text).reverse();
    const match = texts.map((x) => x.match(/handover code: (\d{6})/)).find(Boolean);
    expect(match).toBeTruthy();
    return match![1];
  }
  async function shipped() {
    const p = await paidOrder(t);
    await p.orders.fulfillOrder(p.order.id);
    await p.orders.shipOrder(p.order.id, 'TRK-9', 'GIG');
    const vendorToken = await login(t.app, p.shop.owner.email);
    const buyerToken = await login(t.app, p.buyer.user.email);
    const vendorPatch = (path: string, body: any = {}) =>
      http().patch(`/api/v1/vendors/${p.shop.vendor.id}/orders/${p.order.id}/${path}`).set('Authorization', `Bearer ${vendorToken}`).send(body);
    const buyerPost = (path: string) =>
      http().post(`/api/v1/orders/${p.order.id}/${path}`).set('Authorization', `Bearer ${buyerToken}`);
    return { ...p, vendorPatch, buyerPost };
  }
  const status = async (id: number) => (await m().OrderModel.findByPk(id)).status;

  it('vendors deliver only with the customer’s code', async () => {
    const s = await shipped();
    const code = await codeFor(s.buyer.user.email);
    expect((await s.vendorPatch('deliver', {})).status).toBe(400);
    expect((await s.vendorPatch('deliver', { code: code === '000000' ? '111111' : '000000' })).status).toBe(400);
    expect((await s.vendorPatch('status', { status: 'delivered' })).status).toBe(400);
    expect(await status(s.order.id)).toBe('out_for_delivery');

    const ok = await s.vendorPatch('deliver', { code });
    expect(ok.status).toBe(200);
    expect(await status(s.order.id)).toBe('delivered');
    expect((await s.vendorPatch('deliver', { code })).status).toBe(400);

    // The code doesn't stay readable in the outbox.
    const rows = await m().NotificationModel.findAll({ where: { template: 'order.shipped' } });
    expect(rows.every((r: any) => r.data.code === '[sent]')).toBe(true);
  });

  it('customers cancel a delivery order until it is sent out, for a full refund', async () => {
    const p = await paidOrder(t);
    const token = await login(t.app, p.buyer.user.email);
    const cancel = (id: number) =>
      http().patch(`/api/v1/orders/${id}/cancel`).set('Authorization', `Bearer ${token}`).send({ reason: 'Changed my mind' });

    await p.orders.fulfillOrder(p.order.id); // processing: still cancellable
    const res = await cancel(p.order.id);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(await m().RefundModel.findOne({ where: { order_id: p.order.id } })).toMatchObject({
      status: 'pending',
      amount: p.order.amount_paid,
    });

    const sent = await shipped();
    const sentToken = await login(t.app, sent.buyer.user.email);
    const late = await http().patch(`/api/v1/orders/${sent.order.id}/cancel`).set('Authorization', `Bearer ${sentToken}`).send({});
    expect(late.status).toBe(400);
    expect(await status(sent.order.id)).toBe('out_for_delivery');
  });

  it('never sends the code hash to clients', async () => {
    const s = await shipped();
    const vendorToken = await login(t.app, s.shop.owner.email);
    const buyerToken = await login(t.app, s.buyer.user.email);
    const asVendor = await http().get(`/api/v1/vendors/${s.shop.vendor.id}/orders/${s.order.id}`).set('Authorization', `Bearer ${vendorToken}`);
    const asBuyer = await http().get(`/api/v1/orders/${s.order.id}`).set('Authorization', `Bearer ${buyerToken}`);
    for (const res of [asVendor, asBuyer]) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/handover_code_hash|handover_code_attempts/);
      expect(res.body.data.handover_code_active).toBe(true);
    }
  });

  it('locks after five wrong codes until the customer resends', async () => {
    const s = await shipped();
    const code = await codeFor(s.buyer.user.email);
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await s.vendorPatch('deliver', { code: wrong });
    expect((await s.vendorPatch('deliver', { code })).status).toBe(403);

    // Too soon after the last code.
    expect((await s.buyerPost('handover-code')).status).toBe(400);
    await m().OrderModel.update({ handover_code_sent_at: new Date(Date.now() - 120_000) }, { where: { id: s.order.id } });
    expect((await s.buyerPost('handover-code')).status).toBe(200);
    const fresh = await codeFor(s.buyer.user.email);
    expect((await s.vendorPatch('deliver', { code })).status).toBeGreaterThanOrEqual(400);
    expect((await s.vendorPatch('deliver', { code: fresh })).status).toBe(200);
  });

  it('the customer can confirm; others cannot touch their order', async () => {
    const s = await shipped();
    const other = await makeCustomer(t.sequelize);
    const otherToken = await login(t.app, other.user.email);
    expect((await http().post(`/api/v1/orders/${s.order.id}/confirm-received`).set('Authorization', `Bearer ${otherToken}`)).status).toBe(404);
    expect((await s.buyerPost('confirm-received')).status).toBe(200);
    expect(await status(s.order.id)).toBe('delivered');
  });

  it('pickup orders are completed with the code', async () => {
    const p = await paidOrder(t);
    // The customer collects it (a delivery order goes to a rider instead)
    await m().OrderModel.update({ fulfillment_mode: 'pickup' }, { where: { id: p.order.id } });
    await p.orders.markReadyForPickup(p.order.id);
    const code = await codeFor(p.buyer.user.email);
    const token = await login(t.app, p.shop.owner.email);
    const complete = (body: any) =>
      http().patch(`/api/v1/vendors/${p.shop.vendor.id}/orders/${p.order.id}/complete`).set('Authorization', `Bearer ${token}`).send(body);
    expect((await complete({})).status).toBe(400);
    expect((await complete({ code })).status).toBe(200);
    expect(await status(p.order.id)).toBe('completed');
    expect(await m().VendorLedgerEntryModel.count({ where: { order_id: p.order.id, type: 'sale' } })).toBe(1);
  });

  it('admins can mark it handed over (audited); old deliveries confirm themselves', async () => {
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    try {
      const token = await login(t.app, admin.user.email);
      const s = await shipped();
      const res = await http().post(`/api/v1/admin/orders/${s.order.id}/handed-over`)
        .set('Authorization', `Bearer ${token}`).send({ reason: 'Confirmed by phone' });
      expect(res.status).toBe(200);
      expect(await status(s.order.id)).toBe('delivered');
      expect(await m().AuditLogModel.count({ where: { action: 'order.handed_over', entity_id: s.order.id } })).toBe(1);
    } finally {
      delete process.env.PLATFORM_ADMIN_USER_IDS;
    }

    const late = await shipped();
    const fresh = await shipped();
    await m().OrderModel.update({ shipped_at: new Date(Date.now() - 8 * 86_400_000) }, { where: { id: late.order.id } });
    expect(await t.app.get(DeliveryConfirmService).sweep()).toBe(1);
    expect(await status(late.order.id)).toBe('delivered');
    expect(await status(fresh.order.id)).toBe('out_for_delivery');
  });
});
