import * as request from 'supertest';
import { PaymentProviderError } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, paidOrder } from './fixtures';

describe('refunds', () => {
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
    await t?.close();
  });

  const post = (u: string, body: any = {}, token = adminToken) =>
    http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body);
  const get = (u: string, token = adminToken) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`);
  const m = () => t.sequelize.models as any;
  const ledger = (vendorId: number) => m().VendorLedgerEntryModel.findAll({ where: { vendor_id: vendorId }, order: [['id', 'ASC']], raw: true });

  it('partial refund of a delivered order: money back, status kept, vendor debited', async () => {
    const { order, orders, tx } = await paidOrder(t, { price: 10000, quantity: 2 });
    await deliver(orders, order.id);
    await order.reload();
    const paid = Number(order.amount_paid);

    const res = await post(`/admin/orders/${order.id}/refunds`, { amount: 5000, reason: 'One item damaged' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'completed', amount: '5000.00', provider_refund_id: expect.any(String) });
    expect(t.flutterwave.refunds.at(-1)).toMatchObject({ amount: 5000, transactionId: String(tx.id) });

    await order.reload();
    expect(order.status).toBe('delivered');
    expect(order.amount_refunded).toBe('5000.00');
    const session = await m().CheckoutSessionModel.findByPk(order.checkout_session_id);
    expect(session.payment_status).toBe('partially_refunded');

    const entries = await ledger(order.vendor_id);
    const share = (Number(order.total_amount) - Number(order.platform_fee)) / Number(order.total_amount);
    expect(entries.map((e: any) => e.type)).toEqual(['sale', 'refund']);
    expect(Number(entries[1].amount)).toBeCloseTo(-5000 * share, 2);

    // Too much, then the rest: the order is then fully refunded.
    expect((await post(`/admin/orders/${order.id}/refunds`, { amount: paid, reason: 'Everything' })).status).toBe(400);
    const rest = await post(`/admin/orders/${order.id}/refunds`, { amount: Number((paid - 5000).toFixed(2)), reason: 'Returned' });
    expect(rest.body.data.status).toBe('completed');
    await order.reload();
    expect(order.status).toBe('refunded');
    expect((await m().CheckoutSessionModel.findByPk(order.checkout_session_id)).payment_status).toBe('refunded');
    const sum = (await ledger(order.vendor_id)).reduce((s: number, e: any) => s + Number(e.amount), 0);
    expect(Math.abs(sum)).toBeLessThan(0.02);
  });

  it('unshipped orders are cancelled, not fully refunded; the cancel refund is then sent', async () => {
    const { order, orders } = await paidOrder(t, { price: 8000 });
    const paid = Number(order.amount_paid);
    expect((await post(`/admin/orders/${order.id}/refunds`, { amount: paid, reason: 'Full refund' })).status).toBe(400);

    await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
    const pending = await get('/admin/refunds?status=pending');
    const r = pending.body.data.find((x: any) => x.order_id === order.id);
    expect(r).toMatchObject({ amount: paid.toFixed(2), reason: 'order_cancelled' });
    // The pending refund already covers it all.
    expect((await post(`/admin/orders/${order.id}/refunds`, { amount: 1, reason: 'One more' })).status).toBe(400);

    const sent = await post(`/admin/refunds/${r.id}/process`);
    expect(sent.status).toBe(200);
    expect(sent.body.data.status).toBe('completed');
    await order.reload();
    expect(order.status).toBe('cancelled');
    expect(order.amount_refunded).toBe(paid.toFixed(2));
    expect(await ledger(order.vendor_id)).toHaveLength(0);
    expect((await post(`/admin/refunds/${r.id}/process`)).status).toBe(409);
  });

  it('pending at the provider, refused, and unknown outcomes', async () => {
    const { order, orders } = await paidOrder(t, { price: 10000 });
    await deliver(orders, order.id);

    // Pending at Flutterwave: refresh later.
    t.flutterwave.refundStatus = 'pending';
    const a = (await post(`/admin/orders/${order.id}/refunds`, { amount: 1000, reason: 'Late delivery' })).body.data;
    t.flutterwave.refundStatus = 'completed';
    expect(a.status).toBe('processing');
    t.flutterwave.refunds.at(-1).status = 'completed';
    expect((await post(`/admin/refunds/${a.id}/refresh`)).body.data.status).toBe('completed');

    // Refused: failed, nothing recorded; sending again works.
    t.flutterwave.failNextRefund = new PaymentProviderError('no', 400);
    const b = (await post(`/admin/orders/${order.id}/refunds`, { amount: 1000, reason: 'Missing part' })).body.data;
    expect(b).toMatchObject({ status: 'failed', failure: 'Refund refused by the payment provider' });
    await order.reload();
    expect(order.amount_refunded).toBe('1000.00');
    expect((await post(`/admin/refunds/${b.id}/process`)).body.data.status).toBe('completed');

    // Unknown: stays processing until an admin resolves it.
    t.flutterwave.failNextRefund = new PaymentProviderError('timeout', 504);
    const c = (await post(`/admin/orders/${order.id}/refunds`, { amount: 1000, reason: 'Goodwill credit' })).body.data;
    expect(c.status).toBe('processing');
    expect((await post(`/admin/refunds/${c.id}/refresh`)).status).toBe(409);
    const resolved = await post(`/admin/refunds/${c.id}/resolve`, { outcome: 'completed', note: 'Seen on the dashboard' });
    expect(resolved.body.data.status).toBe('completed');
    await order.reload();
    expect(order.amount_refunded).toBe('3000.00');
    expect(await m().AuditLogModel.count({ where: { action: 'refund.resolve_completed', entity_id: c.id } })).toBe(1);
  });

  it('lists refunds with their order and payment reference for staff (C3)', async () => {
    const { order, orders, tx } = await paidOrder(t, { price: 4000 });
    await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
    await order.reload();
    const expected = {
      order_id: order.id,
      status: 'pending',
      amount: order.amount_paid,
      reason: 'order_cancelled',
      notes: 'Out of stock',
      provider_refund_id: null,
      payment_reference: String(tx.id),
      created_at: expect.any(String),
      updated_at: expect.any(String),
      order: {
        id: order.id,
        order_reference: order.order_reference,
        vendor_id: order.vendor_id,
        status: 'cancelled',
        total_amount: order.total_amount,
        amount_paid: order.amount_paid,
        amount_refunded: '0.00',
      },
    };
    const listed = (await get('/admin/refunds?status=pending&page=1&limit=100')).body.data.find((r: any) => r.order_id === order.id);
    expect(listed).toMatchObject(expected);
    const history = (await get(`/admin/orders/${order.id}/refunds`)).body.data;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject(expected);

    expect((await post(`/admin/refunds/${listed.id}/process`)).body.data.status).toBe('completed');
    const after = (await get(`/admin/orders/${order.id}/refunds`)).body.data[0];
    expect(after).toMatchObject({ status: 'completed', provider_refund_id: expect.any(String), order: { amount_refunded: order.amount_paid } });
  });

  it('is admin only', async () => {
    const { order, shop } = await paidOrder(t);
    const vendorToken = await login(t.app, shop.owner.email);
    expect((await post(`/admin/orders/${order.id}/refunds`, { amount: 100, reason: 'mine' }, vendorToken)).status).toBe(403);
    expect((await get('/admin/refunds', vendorToken)).status).toBe(403);
  });
});
