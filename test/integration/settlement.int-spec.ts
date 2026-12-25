/**
 * Fee, tax & settlement work, phase 3: the settlement settings (hold,
 * holidays, scheduled payouts, account hold, minimum), T+1 credits on the
 * Lagos business-day calendar, the daily scheduled payout run (requests
 * only: staff still approve), retrying failed payouts, recording what the
 * provider reported, and reconciliation.
 */
import * as request from 'supertest';
import { addBusinessDays, lagosMidnight } from 'src/modules/money/business-days';
import { LedgerService } from 'src/modules/money/ledger.service';
import { SettlementService } from 'src/modules/money/settlement.service';
import { STARTING_HOLIDAYS } from 'src/modules/money/settlement-settings';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, makeProduct, paidOrder } from './fixtures';

describe('settlement', () => {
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
  const settle = (body: any) => as(admin.token).patch('/admin/settings/settlement', body);
  const service = () => t.app.get(SettlementService);

  /** A vendor with a payout account (usable now) and `funds` available. */
  async function fundedVendor(funds = 50000, opts: { account?: boolean } = {}) {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    if (opts.account !== false) {
      const acc = await as(token).put(`/vendors/${shop.vendor.id}/payout-account`, { bank_code: '058', account_number: '0123456789' });
      expect(acc.status).toBe(200);
      await m().VendorPayoutAccountModel.update(
        { changed_at: new Date(Date.now() - 48 * 3600_000) },
        { where: { vendor_id: shop.vendor.id } },
      );
    }
    if (funds) await t.app.get(LedgerService).adjust(shop.vendor.id, funds, 'Opening balance', admin.id);
    return { shop, token, vendorId: shop.vendor.id as number };
  }
  const balance = async (v: { token: string; vendorId: number }) =>
    (await as(v.token).get(`/vendors/${v.vendorId}/balance`)).body.data;
  /** 09:00 Lagos on the next business day (default holidays count). */
  const businessNow = () =>
    new Date(lagosMidnight(addBusinessDays(new Date(), 1, STARTING_HOLIDAYS)).getTime() + 9 * 3600_000);

  it('staff read and change the settings; bad values are 400; non-staff 403; changes audited', async () => {
    const before = await as(admin.token).get('/admin/settings/settlement');
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      is_default: true,
      hold_label: '7 days after delivery',
      settings: { hold: { unit: 'calendar_days', days: 7 }, scheduled_payouts: { enabled: false }, minimum_payout: 1000 },
      last_run: null,
    });
    expect(before.body.data.settings.holidays).toContain('2027-01-01');

    const bad = await settle({ hold: { unit: 'business_days', days: 0 } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/hold\.days/);
    expect((await settle({ holidays: ['2027-13-01'] })).status).toBe(400);

    const v = await fundedVendor(0);
    expect((await as(v.token).get('/admin/settings/settlement')).status).toBe(403);
    expect((await as(v.token).patch('/admin/settings/settlement', { hold: { days: 1 } })).status).toBe(403);

    const ok = await settle({ hold: { unit: 'business_days', days: 1 }, holidays: ['2027-01-01'] });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({
      is_default: false,
      hold_label: '1 business day after delivery',
      settings: { hold: { unit: 'business_days', days: 1 }, holidays: ['2027-01-01'], minimum_payout: 1000 },
    });
    const audit = await m().AuditLogModel.findOne({ where: { action: 'platform.settlement_settings' }, order: [['id', 'DESC']] });
    expect(audit.user_id).toBe(admin.id);
    expect(audit.old_values.hold).toEqual({ unit: 'calendar_days', days: 7 });
    expect(audit.new_values.hold).toEqual({ unit: 'business_days', days: 1 });
  });

  it('T+1: new credits are payable from 00:00 Lagos on the next business day; earlier credits keep their date', async () => {
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 10 });
    const first = await paidOrder(t, { shop });
    await deliver(first.orders, first.order.id);
    const oldEntry = await m().VendorLedgerEntryModel.findOne({ where: { order_id: first.order.id, type: 'sale' } });
    const oldAt = new Date(oldEntry.available_at).getTime();
    expect(oldAt - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

    const holidays = ['2027-01-01'];
    await settle({ hold: { unit: 'business_days', days: 1 }, holidays });
    const second = await paidOrder(t, { shop });
    const at = new Date();
    await deliver(second.orders, second.order.id);
    const entry = await m().VendorLedgerEntryModel.findOne({ where: { order_id: second.order.id, type: 'sale' } });
    const expected = lagosMidnight(addBusinessDays(at, 1, holidays));
    expect(new Date(entry.available_at).toISOString()).toBe(expected.toISOString());

    await oldEntry.reload();
    expect(new Date(oldEntry.available_at).getTime()).toBe(oldAt);

    const token = await login(t.app, shop.owner.email);
    const b = await balance({ token, vendorId: shop.vendor.id });
    expect(b.hold).toEqual({ unit: 'business_days', days: 1, label: '1 business day after delivery' });
    expect(b.hold_days).toBe(1);
    expect(new Date(b.next_release.at).toISOString()).toBe(expected.toISOString());
    expect(b.next_release.amount).toBe(entry.amount);

    const ps = await as(token).get(`/vendors/${shop.vendor.id}/payment-settings`);
    expect(ps.status).toBe(200);
    expect(ps.body.data.settlement).toMatchObject({
      hold: { unit: 'business_days', days: 1 },
      scheduled_payouts: false,
      next_scheduled_run: null,
      payout_account_hold_hours: 24,
      minimum_payout: '1000.00',
    });
  });

  it('the scheduled run requests each eligible balance once a business day; staff still approve', async () => {
    const ready = await fundedVendor(20000);
    const noAccount = await fundedVendor(20000, { account: false });
    const busy = await fundedVendor(20000);
    await as(busy.token).post(`/vendors/${busy.vendorId}/payouts`, { amount: 5000 });
    const small = await fundedVendor(500);

    // Off by default: the timer does nothing
    expect(await service().runDaily({ now: businessNow() })).toEqual({ skipped: 'Scheduled payouts are off' });
    await settle({ scheduled_payouts: { enabled: true } });
    expect(await service().runDaily({ now: new Date('2027-01-09T10:00:00Z') })).toEqual({
      skipped: '2027-01-09 is not a business day',
    });
    expect(await service().runDaily({ now: new Date('2027-01-01T10:00:00Z') })).toEqual({
      skipped: '2027-01-01 is not a business day',
    });

    const now = businessNow();
    const run: any = await service().runDaily({ now });
    expect(run.trigger).toBe('schedule');
    const created = run.created.find((c: any) => c.vendor_id === ready.vendorId);
    expect(created).toMatchObject({ amount: '20000.00' });
    expect(run.skipped).toEqual(
      expect.arrayContaining([
        { vendor_id: noAccount.vendorId, reason: 'Add a payout bank account first' },
        { vendor_id: busy.vendorId, reason: 'A payout is already in progress' },
      ]),
    );
    const mentioned = [...run.created, ...run.skipped].map((x: any) => x.vendor_id);
    expect(mentioned).not.toContain(small.vendorId);
    expect((await balance(ready)).available).toBe('0.00');

    // Once a day
    expect(await service().runDaily({ now })).toEqual({ skipped: `Already ran on ${run.date}` });

    // The vendor sees it; it waits for staff like any request
    const mine = (await as(ready.token).get(`/vendors/${ready.vendorId}/payouts`)).body.data[0];
    expect(mine).toMatchObject({ id: created.payout_id, status: 'requested', source: 'scheduled' });
    const row = await m().VendorPayoutModel.findByPk(created.payout_id);
    expect(row.requested_by).toBeNull();
    const ap = await as(admin.token).post(`/admin/payouts/${created.payout_id}/approve`);
    expect(ap.body.data.status).toBe('processing');

    // The last run is on the settings page; staff can run it again (audited)
    expect((await as(admin.token).get('/admin/settings/settlement')).body.data.last_run.date).toBe(run.date);
    const again = await as(admin.token).post('/admin/settlement/run');
    expect(again.status).toBe(200);
    expect(again.body.data.trigger).toBe('staff');
    // Its balance is now 0, so the vendor already paid isn't considered again
    expect([...again.body.data.created, ...again.body.data.skipped].map((x: any) => x.vendor_id)).not.toContain(ready.vendorId);
    expect(again.body.data.skipped).toEqual(
      expect.arrayContaining([{ vendor_id: busy.vendorId, reason: 'A payout is already in progress' }]),
    );
    const audit = await m().AuditLogModel.findOne({ where: { action: 'platform.settlement_run' }, order: [['id', 'DESC']] });
    expect(audit.user_id).toBe(admin.id);
    expect((await as(ready.token).post('/admin/settlement/run')).status).toBe(403);

    const ps = await as(ready.token).get(`/vendors/${ready.vendorId}/payment-settings`);
    expect(ps.body.data.settlement.scheduled_payouts).toBe(true);
    expect(ps.body.data.settlement.next_scheduled_run).toBeTruthy();
  });

  it('the scheduled run skips vendors with refunds in flight', async () => {
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 10 });
    const { order, orders } = await paidOrder(t, { shop });
    await deliver(orders, order.id);
    await m().VendorLedgerEntryModel.update({ available_at: new Date(Date.now() - 1000) }, { where: { order_id: order.id } });
    const token = await login(t.app, shop.owner.email);
    await as(token).put(`/vendors/${shop.vendor.id}/payout-account`, { bank_code: '058', account_number: '0123456789' });
    await m().VendorPayoutAccountModel.update({ changed_at: new Date(Date.now() - 48 * 3600_000) }, { where: { vendor_id: shop.vendor.id } });
    await m().RefundModel.create({ order_id: order.id, amount: '1000.00', status: 'pending', reason: 'test' });
    const run: any = await service().runDaily({ actor: { userId: admin.id } as any });
    expect(run.skipped).toEqual(expect.arrayContaining([{ vendor_id: shop.vendor.id, reason: '1 refund pending or processing' }]));
  });

  it('staff retry a failed payout once: a new request for the same amount that still needs approval', async () => {
    const v = await fundedVendor(10000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 8000 })).body.data;
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/retry`)).status).toBe(409); // not failed
    await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    t.flutterwave.settleTransfer('FAILED', 'Beneficiary account closed');
    await as(admin.token).post(`/admin/payouts/${p.id}/refresh`);
    expect((await balance(v)).available).toBe('10000.00');

    expect((await as(v.token).post(`/admin/payouts/${p.id}/retry`)).status).toBe(403);
    const r = await as(admin.token).post(`/admin/payouts/${p.id}/retry`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'requested', amount: '8000.00', source: 'retry', retry_of: p.id });
    expect(r.body.data.reference).not.toBe(p.reference);
    expect((await balance(v)).available).toBe('2000.00');
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/retry`)).status).toBe(409);
    const detail = (await as(admin.token).get(`/admin/payouts/${p.id}`)).body.data;
    expect(detail.retried_as).toMatchObject({ id: r.body.data.id, status: 'requested' });
    const audit = await m().AuditLogModel.findOne({ where: { action: 'payout.retry', entity_id: r.body.data.id } });
    expect(audit.user_id).toBe(admin.id);
  });

  it('records what the provider reported, and reconciliation flags payouts that do not add up', async () => {
    const recon = async () => (await as(admin.token).get('/admin/settlement/reconciliation')).body.data;
    expect((await as((await fundedVendor(0)).token).get('/admin/settlement/reconciliation')).status).toBe(403);

    // Paid in full, fee recorded: no issue
    const good = await fundedVendor(10000);
    const g = (await as(good.token).post(`/vendors/${good.vendorId}/payouts`, { amount: 5000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${g.id}/approve`);
    Object.assign(t.flutterwave.settleTransfer('SUCCESSFUL'), { fee: 10.75 });
    await as(admin.token).post(`/admin/payouts/${g.id}/refresh`);
    const gd = (await as(admin.token).get(`/admin/payouts/${g.id}`)).body.data;
    expect(gd.provider).toEqual({ status: 'SUCCESSFUL', amount: '5000.00', fee: '10.75' });

    // The provider sent a different amount
    const short = await fundedVendor(10000);
    const s = (await as(short.token).post(`/vendors/${short.vendorId}/payouts`, { amount: 6000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${s.id}/approve`);
    Object.assign(t.flutterwave.settleTransfer('SUCCESSFUL'), { amount: 5900 });
    await as(admin.token).post(`/admin/payouts/${s.id}/refresh`);

    // Paid, then the provider reports it failed: the balance is not touched, staff are told
    const late = await fundedVendor(10000);
    const l = (await as(late.token).post(`/vendors/${late.vendorId}/payouts`, { amount: 7000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${l.id}/approve`);
    const tr = t.flutterwave.settleTransfer('SUCCESSFUL');
    await as(admin.token).post(`/admin/payouts/${l.id}/refresh`);
    tr.status = 'FAILED';
    await http().post('/api/v1/payments/flutterwave/webhook').set('verif-hash', 'x')
      .send({ event: 'transfer.completed', data: { id: tr.id } });
    expect((await balance(late)).available).toBe('3000.00');

    // A ledger entry gone missing
    const lost = await fundedVendor(10000);
    const x = (await as(lost.token).post(`/vendors/${lost.vendorId}/payouts`, { amount: 4000 })).body.data;
    await m().VendorLedgerEntryModel.destroy({ where: { payout_id: x.id } });

    const r = await recon();
    expect(r.payouts_checked).toBeGreaterThanOrEqual(4);
    const byId = new Map(r.issues.map((i: any) => [i.payout_id, i.problems]));
    expect(byId.has(g.id)).toBe(false);
    expect(byId.get(s.id)).toEqual(['The provider sent 5900.00, not 6000.00']);
    expect(byId.get(l.id)).toEqual(['Paid here, but the provider now reports FAILED']);
    expect(byId.get(x.id)).toEqual(['0 payout debits in the ledger (expected 1)']);
  });

  it('asks the provider again about payouts processing for over half an hour', async () => {
    const v = await fundedVendor(10000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 3000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    t.flutterwave.settleTransfer('SUCCESSFUL');
    // Too recent: left alone
    await service().refreshStuck();
    expect((await m().VendorPayoutModel.findByPk(p.id)).status).toBe('processing');
    await m().VendorPayoutModel.update({ reviewed_at: new Date(Date.now() - 31 * 60_000) }, { where: { id: p.id } });
    expect(await service().refreshStuck()).toBeGreaterThanOrEqual(1);
    expect((await m().VendorPayoutModel.findByPk(p.id)).status).toBe('paid');
  });

  it('the account-change hold and minimum come from the settings', async () => {
    const v = await fundedVendor(5000);
    await settle({ minimum_payout: 3000 });
    const low = await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 2000 });
    expect(low.status).toBe(400);
    expect(low.body.message).toMatch(/3,000/);

    await settle({ payout_account_hold_hours: 72 });
    const acc = (await as(v.token).get(`/vendors/${v.vendorId}/payout-account`)).body.data.account;
    expect(new Date(acc.usable_from).getTime() - new Date(acc.changed_at).getTime()).toBe(72 * 3600_000);
    const held = await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 4000 });
    expect(held.status).toBe(409);
    expect(held.body.message).toMatch(/changed recently/);
  });
});
