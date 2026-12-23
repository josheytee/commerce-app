/**
 * Staff (platform) list filters and summaries: businesses, stores, product
 * reports, dispatch, payment problems, refunds and payouts. Counts come from
 * SQL over every matching row; bad filters are refused; staff only.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeProduct, paidOrder } from './fixtures';

describe('platform list filters and summaries', () => {
  let t: TestApp;
  let adminToken: string;
  const m = () => t.sequelize.models as any;
  const get = (path: string, token = adminToken) =>
    request(t.app.getHttpServer()).get(`/api/admin${path}`).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await startTestApp();
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const tag = () => `zq${randomUUID().slice(0, 6)}`;
  const report = (productId: number, reason: string, status = 'open') =>
    m().ProductReportModel.create({ product_id: productId, reason, status });

  it('is for platform staff only, and refuses bad filters', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await login(t.app, shop.owner.email);
    for (const path of ['/vendors/summary', '/stores/summary', '/products/summary', '/deliveries/summary', '/payments/problems/summary', '/refunds/summary', '/payouts/summary']) {
      expect([path, (await get(path, owner)).status]).toEqual([path, 403]);
      expect([path, (await get(path)).status]).toEqual([path, 200]);
    }
    for (const path of [
      '/vendors?documents_to_review=yes', '/vendors/summary?from=2026-12-10&to=2026-12-01', '/stores?status=closed',
      '/stores?no_live_products=1', '/products?reason=ugly', '/products?type_group=food', '/deliveries?limit=500',
      '/payments/problems?kind=weird', '/payments/problems?from=2026-02-30', '/refunds?status=lost', '/payouts?status=lost',
      '/payouts/summary?to=soon',
    ]) {
      expect([path, (await get(path)).status]).toEqual([path, 400]);
    }
  });

  it('businesses: counts by status and to-review; filters combine', async () => {
    const k = tag();
    const make = async (status: string) => {
      const s = await makeProduct(t.sequelize);
      await s.vendor.update({ status, business_name: `${k} ${status} ${randomUUID().slice(0, 4)}` });
      return s;
    };
    const pending = await make('pending');
    const active = await make('active');
    await make('inactive');
    await make('suspended');
    await m().VendorDocumentModel.create({ vendor_id: pending.vendor.id, type: 'cac_certificate', file_key: 'k', mime_type: 'application/pdf', size: 10, status: 'submitted' });
    await report(active.product.id, 'scam');

    const s = (await get(`/vendors/summary?search=${k}`)).body.data;
    expect(s).toEqual({
      total: 4,
      by_status: { pending: 1, active: 1, inactive: 1, suspended: 1, rejected: 0 },
      documents_to_review: 1,
      open_reports: 1,
    });
    const ids = async (q: string) => (await get(`/vendors?search=${k}&${q}`)).body.data.map((v: any) => v.id);
    expect(await ids('status=all&documents_to_review=true')).toEqual([pending.vendor.id]);
    expect(await ids('status=all&open_reports=true')).toEqual([active.vendor.id]);
    expect(await ids('status=inactive')).toHaveLength(1);
    expect(await ids(`status=all&from=${lagosDate(1)}`)).toEqual([]);
    expect(await ids(`status=all&from=${lagosDate(0)}&to=${lagosDate(0)}`)).toHaveLength(4);
    expect((await get(`/vendors?status=all&search=%25${k}`)).body.data).toEqual([]);
  });

  it('stores: not verified means active and not verified; live products and reports', async () => {
    const shop = await makeProduct(t.sequelize);
    const v = shop.vendor.id;
    const add = (extra: Record<string, any>) =>
      m().StoreModel.create({ vendor_id: v, name: `S ${randomUUID().slice(0, 6)}`, slug: `s-${randomUUID().slice(0, 8)}`, status: 'active', ...extra }, { validate: false });
    const verified = await add({ is_verified: true });
    const suspended = await add({ status: 'suspended' });
    await add({ status: 'inactive' });
    await report(shop.product.id, 'counterfeit');

    const s = (await get(`/stores/summary?vendor_id=${v}`)).body.data;
    expect(s).toEqual({
      total: 4,
      by_status: { active: 2, inactive: 1, suspended: 1 },
      active_verified: 1,
      active_unverified: 1,
      open_reports: 1,
      no_live_products: 3,
    });
    const ids = async (q: string) => (await get(`/stores?vendor_id=${v}&${q}`)).body.data.map((x: any) => x.id).sort();
    expect(await ids('status=active&verified=false')).toEqual([shop.store.id]);
    expect(await ids('verified=true')).toEqual([verified.id]);
    expect(await ids('status=suspended,inactive')).toHaveLength(2);
    expect(await ids('open_reports=true')).toEqual([shop.store.id]);
    expect(await ids('no_live_products=false')).toEqual([shop.store.id]);
    expect(await ids('no_live_products=true')).not.toContain(shop.store.id);
    expect(await ids(`status=suspended&from=${lagosDate(0)}`)).toEqual([suspended.id]);
  });

  it('product reports: counts and reasons for a business; reason and type filters', async () => {
    const shop = await makeProduct(t.sequelize);
    const v = shop.vendor.id;
    const u = randomUUID().slice(0, 6);
    const service = await m().ProductModel.create(
      { name: `Svc ${u}`, slug: `svc-${u}`, store_id: shop.store.id, vendor_id: v, status: 'published', product_type: 'service', is_active: true },
      { validate: false },
    );
    const taken = await m().ProductModel.create(
      { name: `Gone ${u}`, slug: `gone-${u}`, store_id: shop.store.id, vendor_id: v, status: 'published', product_type: 'simple', is_active: true, removed_at: new Date(), review_requested_at: new Date() },
      { validate: false },
    );
    await report(shop.product.id, 'counterfeit');
    await report(shop.product.id, 'scam');
    await report(service.id, 'scam');
    await report(service.id, 'offensive', 'dismissed');

    const s = (await get(`/products/summary?vendor_id=${v}`)).body.data;
    expect(s).toMatchObject({ reported: 2, open_reports: 3, review_requested: 1, removed: 1 });
    expect(s.by_reason).toMatchObject({ counterfeit: 1, scam: 2, offensive: 0, other: 0 });
    const ids = async (q: string) => (await get(`/products?vendor_id=${v}&${q}`)).body.data.map((x: any) => x.id).sort();
    expect(await ids('view=reported&reason=counterfeit')).toEqual([shop.product.id]);
    expect(await ids('view=reported&reason=scam,offensive')).toEqual([shop.product.id, service.id].sort());
    expect(await ids('view=reported&reason=offensive')).toEqual([]);
    expect(await ids('view=reported&type_group=service')).toEqual([service.id]);
    expect(await ids('view=review_requested')).toEqual([taken.id]);
  });

  it('dispatch: counts per tab in one call; paged and filtered by business and reference', async () => {
    const first = await paidOrder(t);
    const v = first.shop.vendor.id;
    const second = await paidOrder(t, { shop: first.shop });
    await m().ShipmentModel.update({ rider_requested_at: new Date() }, { where: { order_id: second.order.id } });

    expect((await get(`/deliveries/summary?vendor_id=${v}`)).body.data).toEqual({ requested: 1, unassigned: 2, active: 0 });
    const page = await get(`/deliveries?state=unassigned&vendor_id=${v}&limit=1`);
    expect(page.body.meta.pagination).toMatchObject({ totalItems: 2, totalPages: 2 });
    const found = await get(`/deliveries?state=unassigned&search=${second.order.order_reference}`);
    expect(found.body.data.map((x: any) => x.order_id)).toEqual([second.order.id]);
    expect((await get(`/deliveries/summary?search=${first.order.order_reference}`)).body.data).toEqual({ requested: 0, unassigned: 1, active: 0 });
  });

  it('payment problems: paged, by kind, open amount by currency', async () => {
    const k = tag();
    const event = (extra: Record<string, any>) =>
      m().PaymentEventModel.create({ provider: 'flutterwave', source: 'webhook', provider_event_id: randomUUID(), status: 'successful', tx_ref: `${k}-${randomUUID().slice(0, 4)}`, currency: 'NGN', ...extra });
    const notApplied = await event({ error: 'boom', amount: '1000.00' });
    await event({ outcome: 'amount_mismatch', processed_at: new Date(), amount: '2500.50' });
    await event({ outcome: 'duplicate_payment', processed_at: new Date(), amount: '300.00', resolved_at: new Date() });
    await event({ outcome: 'confirmed', processed_at: new Date(), amount: '999.00' });

    const s = (await get(`/payments/problems/summary?search=${k}`)).body.data;
    expect(s.open).toBe(2);
    expect(s.resolved).toBe(1);
    expect(s.open_by_kind).toMatchObject({ not_applied: 1, amount_mismatch: 1, duplicate_payment: 0, overpaid: 0 });
    expect(s.open_amounts).toEqual([{ currency: 'NGN', amount: 3500.5 }]);
    const list = await get(`/payments/problems?search=${k}&kind=not_applied`);
    expect(list.body.data.map((e: any) => e.id)).toEqual([notApplied.id]);
    expect(list.body.data[0].kind).toBe('not_applied');
    const paged = await get(`/payments/problems?search=${k}&limit=1`);
    expect(paged.body.meta.pagination).toMatchObject({ totalItems: 2, totalPages: 2 });
    expect((await get(`/payments/problems?search=${k}&status=resolved`)).body.data).toHaveLength(1);
    expect((await get(`/payments/problems?search=${k}&from=${lagosDate(1)}`)).body.data).toEqual([]);
  });

  it('refunds: counts and amounts by status for a business; filters combine; business shown', async () => {
    const p = await paidOrder(t, { price: 10000 });
    const v = p.shop.vendor.id;
    const other = await paidOrder(t);
    await m().RefundModel.create({ order_id: p.order.id, amount: '1000.00', status: 'completed', reason: 'Damaged' });
    await m().RefundModel.create({ order_id: p.order.id, amount: '500.00', status: 'failed', reason: 'Late' });
    await m().RefundModel.create({ order_id: other.order.id, amount: '700.00', status: 'completed', reason: 'Other shop' });

    const s = (await get(`/refunds/summary?vendor_id=${v}`)).body.data;
    expect(s.by_status).toEqual([
      { status: 'completed', currency: 'NGN', count: 1, amount: 1000 },
      { status: 'failed', currency: 'NGN', count: 1, amount: 500 },
    ]);
    const list = await get(`/refunds?vendor_id=${v}&status=completed,failed`);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data[0].vendor).toEqual({ id: v, business_name: p.shop.vendor.business_name });
    expect((await get(`/refunds?search=${other.order.order_reference}`)).body.data.map((x: any) => x.order_id)).toEqual([other.order.id]);
    expect((await get(`/refunds?vendor_id=${v}&status=pending`)).body.data).toEqual([]);
    expect((await get(`/refunds?vendor_id=${v}&from=${lagosDate(1)}`)).body.meta.pagination.totalItems).toBe(0);
  });

  it('payouts: by status for a period, and what vendors are owed from the ledger', async () => {
    const shop = await makeProduct(t.sequelize);
    const v = shop.vendor.id;
    const payout = (status: string, amount: string) =>
      m().VendorPayoutModel.create({
        vendor_id: v, amount, currency: 'NGN', status, reference: `PO-${randomUUID()}`, bank_code: '058', bank_name: 'Bank',
        account_number: '0123456789', account_name: 'Shop', requested_by: shop.owner.id,
      });
    await payout('paid', '2000.00');
    await payout('rejected', '500.00');
    await payout('requested', '700.00');
    const later = new Date(Date.now() + 3 * 86_400_000);
    await m().VendorLedgerEntryModel.bulkCreate([
      { vendor_id: v, type: 'adjustment', amount: '5000.00', available_at: new Date(), description: 'a' },
      { vendor_id: v, type: 'adjustment', amount: '1200.00', available_at: later, description: 'b' },
    ]);

    const s = (await get(`/payouts/summary?vendor_id=${v}`)).body.data;
    expect(s.by_status).toEqual([
      { status: 'paid', currency: 'NGN', count: 1, amount: 2000 },
      { status: 'rejected', currency: 'NGN', count: 1, amount: 500 },
      { status: 'requested', currency: 'NGN', count: 1, amount: 700 },
    ]);
    expect(s.owed).toEqual([{ currency: 'NGN', available: 5000, pending: 1200 }]);
    const ranged = (await get(`/payouts/summary?vendor_id=${v}&from=${lagosDate(1)}`)).body.data;
    expect(ranged.by_status).toEqual([]);
    expect(ranged.owed).toEqual(s.owed);
    expect((await get(`/payouts?vendor_id=${v}`)).body.data.map((x: any) => x.status)).toEqual(['requested']);
    expect((await get(`/payouts?vendor_id=${v}&status=paid,rejected`)).body.data).toHaveLength(2);
    expect((await get(`/payouts?vendor_id=${v}&status=paid&from=${lagosDate(1)}`)).body.data).toEqual([]);
  });
});
