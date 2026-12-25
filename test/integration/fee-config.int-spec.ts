/**
 * Fee, tax & settlement work, phase 2: staff settings for the platform fee,
 * VAT and service charge; the vendor's choice of who pays the fee; and that
 * checkout, the order, the payment and the ledger all follow them, while
 * orders already placed keep what they recorded.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { deliver, lagosDate, login, makeCustomer, makeProduct, makeService, paidOrder } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';

describe('fee, VAT and service charge settings', () => {
  let t: TestApp;
  let adminToken: string;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterEach(async () => m().PlatformSettingModel.destroy({ where: {} }));
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const admin = (method: 'get' | 'patch', body?: any) => {
    const r = (http() as any)[method]('/api/v1/admin/settings/fees').set('Authorization', `Bearer ${adminToken}`);
    return body ? r.send(body) : r;
  };
  const as = (token: string) => ({
    get: (u: string) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
    put: (u: string, b: any) => http().put(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    post: (u: string, b: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
  });
  const quote = async (shop: any, extra: any = {}) => {
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1, ...extra,
    } as any);
    const token = await login(t.app, buyer.user.email);
    const res = await as(token).post('/orders/checkout/quote', extra.booking_date ? {} : { shipping_address_id: buyer.address.id });
    return { res, buyer, token };
  };

  it('staff read and change the settings; bad values are 400; non-staff 403; every change audited', async () => {
    const before = await admin('get');
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ is_default: true, settings: { vat: { rate: 0.075 } } });

    const bad = await admin('patch', { vat: { rate: 2 } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/vat\.rate/);

    const ok = await admin('patch', { service_charge: { enabled: true, rate: 0.02, bearer: 'customer' } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.is_default).toBe(false);
    expect(ok.body.data.settings.service_charge).toEqual({ enabled: true, rate: 0.02, fixed: 0, bearer: 'customer' });
    expect(ok.body.data.settings.vat.rate).toBe(0.075); // untouched parts kept

    const audit = await m().AuditLogModel.findOne({ where: { action: 'platform.fee_settings' }, order: [['id', 'DESC']] });
    expect(audit.new_values.service_charge.enabled).toBe(true);
    expect(audit.old_values.service_charge.enabled).toBe(false);

    const someone = await makeCustomer(t.sequelize);
    const denied = await as(await login(t.app, someone.user.email)).get('/admin/settings/fees');
    expect(denied.status).toBe(403);
  });

  it('customer pays the platform fee: shown in the quote, charged, recorded; the vendor earns the rest', async () => {
    await admin('patch', { platform_fee: { vendor_can_choose: true } });
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 20 });
    const owner = as(await login(t.app, shop.owner.email));
    const chose = await owner.put(`/vendors/${shop.vendor.id}/payment-settings`, { platform_fee_bearer: 'customer' });
    expect(chose.status).toBe(200);
    expect(chose.body.data.platform_fee).toMatchObject({ bearer: 'customer', chosen_bearer: 'customer', rate: 0.1 });

    const { res } = await quote(shop);
    expect(res.status).toBe(200);
    // ₦10,000 + VAT 750 + delivery 1,500 + platform fee 1,000
    expect(res.body.data).toMatchObject({ subtotal: '10000.00', tax: '750.00', customer_fee: '1000.00', service_charge: '0.00', total: '13250.00' });
    expect(res.body.data.orders[0]).toMatchObject({ customer_fee: '1000.00', vat_rate: '0.0750' });

    const { order, orders, tx } = await paidOrder(t, { shop });
    expect(tx.amount).toBe(13250); // what the customer was quoted is what was charged
    expect(order.status).not.toBe('pending_payment');
    expect(order).toMatchObject({
      platform_fee_bearer: 'customer', customer_fee_amount: '1000.00', platform_fee: '1000.00',
      total_amount: '13250.00', vendor_earnings: '12250.00',
    });
    await deliver(orders, order.id);
    const sale = await m().VendorLedgerEntryModel.findOne({ where: { order_id: order.id, type: 'sale' } });
    expect(sale.amount).toBe('12250.00');

    // The invoice shows the fee the customer paid
    const buyerToken = await login(t.app, (await m().UserModel.findOne({ where: { id: (await m().CustomerModel.findByPk(order.customer_id)).user_id } })).email);
    const inv = await as(buyerToken).get(`/orders/${order.id}/invoice`);
    expect(inv.status).toBe(200);
    expect(inv.body.data.totals).toMatchObject({ customer_fee: '1000.00', service_charge: '0.00', vat_rate: '0.0750', total: '13250.00' });
  });

  it("vendors can't choose while the platform doesn't allow it, and only owners may change it", async () => {
    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 5 });
    const owner = as(await login(t.app, shop.owner.email));
    const locked = await owner.put(`/vendors/${shop.vendor.id}/payment-settings`, { platform_fee_bearer: 'customer' });
    expect(locked.status).toBe(403);
    const view = await owner.get(`/vendors/${shop.vendor.id}/payment-settings`);
    expect(view.status).toBe(200);
    expect(view.body.data.platform_fee).toMatchObject({ bearer: 'vendor', vendor_can_choose: false });
    expect(view.body.data.examples).toHaveLength(1);
    expect(view.body.data.examples[0]).toMatchObject({ customer_pays: '10750.00', you_earn: '9750.00' });

    const stranger = await makeProduct(t.sequelize);
    const other = as(await login(t.app, stranger.owner.email));
    expect((await other.get(`/vendors/${shop.vendor.id}/payment-settings`)).status).toBe(404);
  });

  it('VAT exemptions by product kind and by vendor category', async () => {
    const svc = await makeService(t.sequelize, { price: 5000 });
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 5 });
    const k = Date.now();
    const cat = await m().CategoryModel.create({ name: `Exempt ${k}`, slug: `exempt-${k}` });
    await shop.vendor.update({ category_id: cat.id });

    const patched = await admin('patch', { vat: { exempt_product_kinds: ['service'], exempt_category_ids: [cat.id] } });
    expect(patched.status).toBe(200);
    expect((await admin('patch', { vat: { exempt_category_ids: [999999999] } })).status).toBe(400);

    const s = await quote(svc, { booking_date: lagosDate(3), start_time: '11:00' });
    expect(s.res.status).toBe(200);
    expect(s.res.body.data).toMatchObject({ tax: '0.00', total: '5000.00' });

    const g = await quote(shop);
    expect(g.res.body.data).toMatchObject({ subtotal: '10000.00', tax: '0.00' });
  });

  it('service charge: customer-borne is added and shown; vendor-borne comes out of earnings and is not shown', async () => {
    await admin('patch', { service_charge: { enabled: true, rate: 0.01, fixed: 50, bearer: 'customer' } });
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 20 });
    const { res } = await quote(shop);
    expect(res.body.data).toMatchObject({ service_charge: '150.00', total: '12400.00' });

    await admin('patch', { service_charge: { bearer: 'vendor' } });
    const { order } = await paidOrder(t, { shop });
    expect(order).toMatchObject({ service_charge_amount: '150.00', service_charge_bearer: 'vendor', total_amount: '12250.00' });
    expect(order.vendor_earnings).toBe('11100.00'); // 12,250 − fee 1,000 − service charge 150

    const buyer = await m().CustomerModel.findByPk(order.customer_id);
    const user = await m().UserModel.findByPk(buyer.user_id);
    const mine = await as(await login(t.app, user.email)).get(`/orders/${order.id}`);
    expect(mine.body.data.service_charge_amount).toBe('0.00');
    expect(mine.body.data).not.toHaveProperty('service_charge_bearer');
  });

  it('a settings change never touches an order already placed', async () => {
    const { order } = await paidOrder(t, { price: 10000 });
    await admin('patch', {
      vat: { rate: 0.1 },
      platform_fee: { default_rate: 0.2, max_rate: 0.5 },
      service_charge: { enabled: true, rate: 0.05, bearer: 'customer' },
    });
    const again = await m().OrderModel.findByPk(order.id);
    expect(again.toJSON()).toMatchObject({
      tax_amount: order.tax_amount, vat_rate: order.vat_rate, platform_fee: order.platform_fee,
      total_amount: order.total_amount, vendor_earnings: order.vendor_earnings, service_charge_amount: '0.00',
    });
  });

  it("staff can't set a vendor's commission outside the platform range; a new range lists vendors outside it", async () => {
    const shop = await makeProduct(t.sequelize);
    const set = (rate: number) =>
      http().patch(`/api/v1/admin/vendors/${shop.vendor.id}/commission`).set('Authorization', `Bearer ${adminToken}`).send({ rate });
    expect((await set(0.3)).status).toBe(200);
    const narrowed = await admin('patch', { platform_fee: { min_rate: 0.05, max_rate: 0.2, default_rate: 0.1 } });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.data.vendors_outside_range.map((v: any) => v.id)).toContain(shop.vendor.id);
    const out = await set(0.25);
    expect(out.status).toBe(400);
    expect(out.body.message).toMatch(/between 5\.00% and 20\.00%/);
    expect((await set(0.15)).status).toBe(200);
  });

  it('the checkout from the cart charges what the quote showed, with every charge on', async () => {
    await admin('patch', {
      platform_fee: { vendor_can_choose: true },
      service_charge: { enabled: true, rate: 0.015, fixed: 0, bearer: 'customer' },
    });
    const a = await makeProduct(t.sequelize, { price: 2499.99, stock: 20 });
    const b = await makeProduct(t.sequelize, { price: 777.77, stock: 20 });
    await a.vendor.update({ platform_fee_bearer: 'customer' });
    const buyer = await makeCustomer(t.sequelize);
    for (const s of [a, b]) {
      await t.app.get(CartService).addToCart(buyer.customer.id, {
        product_id: s.product.id, product_variant_id: s.variant.id, store_id: s.store.id, quantity: 3,
      } as any);
    }
    const token = await login(t.app, buyer.user.email);
    const q = await as(token).post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(q.status).toBe(200);
    const c = await as(token).post('/orders/checkout/from-cart', { idempotency_key: randomUUID(), shipping_address_id: buyer.address.id });
    expect(c.status).toBe(201);
    expect(c.body.data.checkout_session.total_amount).toBe(q.body.data.total);
    expect(t.flutterwave.pages.at(-1)!.amount).toBe(Number(q.body.data.total));
  });
});
