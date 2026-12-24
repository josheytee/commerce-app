/**
 * Fee, tax & settlement work, phase 4: instant payouts. Off for the platform
 * and for every business until staff turn them on; only money already
 * available; a fee kept by Ojalanta (the transfer sends amount - fee); staff
 * still approve, and instant requests are listed first.
 */
import * as request from 'supertest';
import { LedgerService } from 'src/modules/money/ledger.service';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, makeMember, makeProduct, paidOrder } from './fixtures';

describe('instant payouts', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let admin: { id: number; token: string };
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const a = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(a.user.id);
    admin = { id: a.user.id, token: await login(t.app, a.user.email) };
  });
  afterEach(async () => m().PlatformSettingModel.destroy({ where: {} }));
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const as = (token: string) => ({
    get: (u: string) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
    post: (u: string, b: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    patch: (u: string, b: any) => http().patch(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
    put: (u: string, b: any) => http().put(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(b),
  });
  const offerInstant = () => as(admin.token).patch('/admin/settings/settlement', { instant: { enabled: true } });
  const enable = (vendorId: number, enabled = true) =>
    as(admin.token).patch(`/admin/vendors/${vendorId}/instant-payouts`, { enabled, reason: 'test' });

  async function fundedVendor(funds = 50000) {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    await as(token).put(`/vendors/${shop.vendor.id}/payout-account`, { bank_code: '058', account_number: '0123456789' });
    await m().VendorPayoutAccountModel.update({ changed_at: new Date(Date.now() - 48 * 3600_000) }, { where: { vendor_id: shop.vendor.id } });
    if (funds) await t.app.get(LedgerService).adjust(shop.vendor.id, funds, 'Opening balance', admin.id);
    return { shop, token, vendorId: shop.vendor.id as number };
  }
  const quote = (v: { token: string; vendorId: number }, amount?: number) =>
    as(v.token).get(`/vendors/${v.vendorId}/payouts/instant${amount ? `?amount=${amount}` : ''}`);

  it('is off until staff offer it and enable the business; the quote says why', async () => {
    const v = await fundedVendor(50000);
    let q = (await quote(v)).body.data;
    expect(q).toMatchObject({ eligible: false, available: '50000.00', amount: '50000.00', fee: '500.00', you_receive: '49500.00' });
    expect(q.reasons).toEqual(['Ojalanta is not offering instant payouts at the moment']);
    expect(q).toMatchObject({ offered: false, enabled_for_you: false });
    expect((await as(v.token).post(`/vendors/${v.vendorId}/payouts/instant`, { amount: 10000 })).status).toBe(409);

    await offerInstant();
    q = (await quote(v)).body.data;
    expect(q.reasons).toEqual(['Instant payouts are not turned on for your business; ask Ojalanta']);

    // Only staff switch a business on; it is audited
    expect((await as(v.token).patch(`/admin/vendors/${v.vendorId}/instant-payouts`, { enabled: true })).status).toBe(403);
    const on = await enable(v.vendorId);
    expect(on.status).toBe(200);
    expect(on.body.data).toEqual({ vendor_id: v.vendorId, instant_payouts_enabled: true });
    const audit = await m().AuditLogModel.findOne({ where: { action: 'vendor.instant_payouts', entity_id: v.vendorId } });
    expect(audit.user_id).toBe(admin.id);
    expect(audit.new_values).toEqual({ instant_payouts_enabled: true, reason: 'test' });
    const detail = await as(admin.token).get(`/admin/vendors/${v.vendorId}`);
    expect(detail.body.data.instant_payouts_enabled).toBe(true);

    q = (await quote(v, 1000)).body.data;
    expect(q).toMatchObject({ offered: true, enabled_for_you: true, eligible: true, reasons: [], amount: '1000.00', fee: '100.00', you_receive: '900.00' });
    expect((await quote(v, 60000)).body.data.reasons).toEqual(['Only NGN 50000.00 is available now']);
    expect((await quote(v, 500)).body.data.reasons).toEqual(['The smallest payout is NGN 1,000']);

    const ps = await as(v.token).get(`/vendors/${v.vendorId}/payment-settings`);
    expect(ps.body.data.settlement.instant_offered).toBe(true);
  });

  it('only available money goes; held earnings say when they are released', async () => {
    await offerInstant();
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 5 });
    const { order, orders } = await paidOrder(t, { shop });
    await deliver(orders, order.id); // on hold (7 days by default)
    const token = await login(t.app, shop.owner.email);
    await as(token).put(`/vendors/${shop.vendor.id}/payout-account`, { bank_code: '058', account_number: '0123456789' });
    await m().VendorPayoutAccountModel.update({ changed_at: new Date(Date.now() - 48 * 3600_000) }, { where: { vendor_id: shop.vendor.id } });
    await enable(shop.vendor.id);
    const q = (await quote({ token, vendorId: shop.vendor.id }, 1000)).body.data;
    expect(q.eligible).toBe(false);
    expect(q.available).toBe('0.00');
    expect(q.reasons).toEqual(['Only NGN 0.00 is available now']);
    expect(q.next_release.amount).toBe((await m().VendorLedgerEntryModel.findOne({ where: { order_id: order.id } })).amount);
  });

  it('the owner asks; it is listed first for staff; approval sends amount less the fee; failure returns it all', async () => {
    await offerInstant();
    const other = await fundedVendor(20000);
    const v = await fundedVendor(50000);
    await enable(v.vendorId);

    // A standard request from another business, made first
    const standard = (await as(other.token).post(`/vendors/${other.vendorId}/payouts`, { amount: 5000 })).body.data;

    // Staff of the business may look, not ask; strangers don't see it at all
    const staffMember = await makeMember(t.sequelize, v.vendorId, ['finance:view']);
    const staffToken = await login(t.app, staffMember.email);
    expect((await quote({ token: staffToken, vendorId: v.vendorId })).status).toBe(200);
    expect((await as(staffToken).post(`/vendors/${v.vendorId}/payouts/instant`, { amount: 30000 })).status).toBe(403);
    const stranger = await makeCustomer(t.sequelize);
    expect((await quote({ token: await login(t.app, stranger.user.email), vendorId: v.vendorId })).status).toBe(404);

    const res = await as(v.token).post(`/vendors/${v.vendorId}/payouts/instant`, { amount: 30000 });
    expect(res.status).toBe(201);
    const p = res.body.data;
    expect(p).toMatchObject({ status: 'requested', source: 'instant', amount: '30000.00', fee_amount: '300.00', net_amount: '29700.00' });
    expect((await quote(v)).body.data.available).toBe('20000.00'); // the whole amount is reserved
    expect((await quote(v)).body.data.reasons).toContain(`A payout (${p.reference}) is already in progress`);
    const audit = await m().AuditLogModel.findOne({ where: { action: 'payout.instant_request', entity_id: p.id } });
    expect(audit.new_values.fee).toBe('300.00');

    const list = (await as(admin.token).get('/admin/payouts')).body.data.map((x: any) => x.id);
    expect(list.indexOf(p.id)).toBeLessThan(list.indexOf(standard.id));
    expect(list[0]).toBe(p.id);

    await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(t.flutterwave.transfers.at(-1).input).toMatchObject({ reference: p.reference, amount: 29700 });
    t.flutterwave.settleTransfer('FAILED', 'Bank unavailable');
    await as(admin.token).post(`/admin/payouts/${p.id}/refresh`);
    expect((await quote(v)).body.data.available).toBe('50000.00');

    // Paid this time: the ledger shows the whole amount out; the provider sent the net, which reconciles
    const p2 = (await as(v.token).post(`/vendors/${v.vendorId}/payouts/instant`, { amount: 10000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${p2.id}/approve`);
    t.flutterwave.settleTransfer('SUCCESSFUL');
    await as(admin.token).post(`/admin/payouts/${p2.id}/refresh`);
    expect((await quote(v)).body.data.available).toBe('40000.00');
    const recon = (await as(admin.token).get('/admin/settlement/reconciliation')).body.data;
    expect(recon.issues.map((i: any) => i.payout_id)).not.toContain(p2.id);
    const summary = (await as(admin.token).get(`/admin/payouts/summary?vendor_id=${v.vendorId}`)).body.data;
    expect(summary.instant_fees).toEqual({ count: 1, amount: 100 });

    // Switched off again: no more instant requests
    await enable(v.vendorId, false);
    expect((await as(v.token).post(`/vendors/${v.vendorId}/payouts/instant`, { amount: 10000 })).status).toBe(409);
  });

  it('staff set the fee; the quote follows', async () => {
    const bad = await as(admin.token).patch('/admin/settings/settlement', { instant: { fee_min: 5000, fee_max: 100 } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/instant\.fee_min/);
    await as(admin.token).patch('/admin/settings/settlement', { instant: { enabled: true, fee_rate: 0.02, fee_min: 50, fee_max: 500 } });
    const v = await fundedVendor(50000);
    await enable(v.vendorId);
    expect((await quote(v, 10000)).body.data).toMatchObject({ fee: '200.00', you_receive: '9800.00' });
    expect((await quote(v, 40000)).body.data).toMatchObject({ fee: '500.00', you_receive: '39500.00' });
  });
});
