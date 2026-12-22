import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, paidOrder } from './fixtures';

// What a customer can read about an order: the order itself (without the
// marketplace's and vendor's internals), its delivery progress, and its invoice.
describe('order details, tracking and invoices', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const get = (token: string, path: string) =>
    http().get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

  it('customers see their order without cost prices, commission or vendor KYC', async () => {
    const p = await paidOrder(t, { price: 12000 });
    const token = await login(t.app, p.buyer.user.email);

    for (const res of [
      await get(token, `/orders/${p.order.id}`),
      await get(token, `/orders?limit=5`),
    ]) {
      expect(res.status).toBe(200);
      const order = res.body.data.orders ? res.body.data.orders[0] : res.body.data;
      const json = JSON.stringify(order);
      expect(order.id).toBe(p.order.id);
      expect(order.total_amount).toBeDefined();
      expect(order.items[0].product_variant_snapshot.price).toBeDefined();
      for (const secret of ['cost_price', 'platform_fee', 'commission_rate', 'internal_notes', 'idempotency_key', 'payment_metadata', 'tax_id', 'document_url', 'registration_number']) {
        expect(json).not.toContain(`"${secret}"`);
      }
    }
    // Still there for the vendor
    const vendorToken = await login(t.app, p.shop.owner.email);
    const vendorView = await get(vendorToken, `/vendors/${p.shop.vendor.id}/orders/${p.order.id}`);
    expect(vendorView.status).toBe(200);
    expect(vendorView.body.data.platform_fee).toBeDefined();
  });

  it('tracking names the products and shows each step with its time', async () => {
    const p = await paidOrder(t);
    const token = await login(t.app, p.buyer.user.email);

    let res = await get(token, `/orders/${p.order.id}/tracking`);
    expect(res.status).toBe(200);
    expect(res.body.data.items[0].product_name).toBe(p.shop.product.name);
    expect(res.body.data.timeline.map((s: any) => s.status)).toEqual(expect.arrayContaining(['placed', 'paid']));

    await p.orders.fulfillOrder(p.order.id);
    await p.orders.shipOrder(p.order.id, 'TRK-42', 'GIG');
    res = await get(token, `/orders/${p.order.id}/tracking`);
    const steps = res.body.data.timeline.map((s: any) => s.status);
    expect(steps.indexOf('placed')).toBeLessThan(steps.indexOf('processing'));
    expect(steps).toEqual(expect.arrayContaining(['processing', 'out_for_delivery']));
    const times = res.body.data.timeline.map((s: any) => s.at);
    expect([...times].sort()).toEqual(times);
    expect(res.body.data.shipments[0]).toMatchObject({ tracking_number: 'TRK-42', carrier: 'GIG' });

    // Someone else's order does not exist for them
    const other = await makeCustomer(t.sequelize);
    expect((await get(await login(t.app, other.user.email), `/orders/${p.order.id}/tracking`)).status).toBe(404);
  });

  it('the invoice carries the order’s own amounts and is issued once paid', async () => {
    const p = await paidOrder(t, { price: 12000, quantity: 2 });
    const token = await login(t.app, p.buyer.user.email);
    const order = (await m().OrderModel.findByPk(p.order.id)).get({ plain: true });

    const res = await get(token, `/orders/${p.order.id}/invoice`);
    expect(res.status).toBe(200);
    const inv = res.body.data;
    expect(inv.invoice_number).toBe(order.order_reference.replace(/^ORD-/, 'INV-'));
    expect(inv.currency).toBe('NGN');
    expect(inv.status).toBe('paid');
    expect(inv.seller.business_name).toBe(p.shop.vendor.business_name);
    expect(inv.buyer.email).toBe(p.buyer.user.email);
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0]).toMatchObject({ description: p.shop.product.name, quantity: 2, unit_price: '12000.00', total: '24000.00' });
    expect(inv.totals).toMatchObject({
      subtotal: Number(order.subtotal).toFixed(2),
      shipping: Number(order.shipping_amount).toFixed(2),
      tax: Number(order.tax_amount).toFixed(2),
      total: Number(order.total_amount).toFixed(2),
      amount_paid: Number(order.total_amount).toFixed(2),
      amount_due: '0.00',
    });
    expect(JSON.stringify(inv)).not.toMatch(/commission|platform_fee|cost_price/);

    const other = await makeCustomer(t.sequelize);
    expect((await get(await login(t.app, other.user.email), `/orders/${p.order.id}/invoice`)).status).toBe(404);
  });

  it('there is no invoice before payment', async () => {
    const p = await paidOrder(t);
    await m().OrderModel.update({ paid_at: null }, { where: { id: p.order.id } });
    await m().CheckoutSessionModel.update({ paid_at: null }, { where: { id: p.order.checkout_session_id } });
    const token = await login(t.app, p.buyer.user.email);
    expect((await get(token, `/orders/${p.order.id}/invoice`)).status).toBe(409);
  });

  it('vendors get the invoice for their own orders, with order:view', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const path = `/vendors/${v}/orders/${p.order.id}/invoice`;

    expect((await get(await login(t.app, p.shop.owner.email), path)).status).toBe(200);
    const viewer = await login(t.app, (await makeMember(t.sequelize, v, ['order:view'])).email);
    expect((await get(viewer, path)).status).toBe(200);
    const noPerm = await login(t.app, (await makeMember(t.sequelize, v, ['product:view'])).email);
    expect((await get(noPerm, path)).status).toBe(403);

    // Another vendor's order is not found through this vendor's path
    const q = await paidOrder(t);
    expect((await get(await login(t.app, p.shop.owner.email), `/vendors/${v}/orders/${q.order.id}/invoice`)).status).toBe(404);
  });
});
