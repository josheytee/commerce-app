import * as request from 'supertest';
import { PaymentProviderError } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { LedgerService } from 'src/modules/money/ledger.service';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, makeProduct, paidOrder } from './fixtures';

describe('vendor payouts', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let admin: { id: number; token: string };

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    process.env.PAYOUT_ACCOUNT_COOLDOWN_HOURS = '0';
    const a = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(a.user.id);
    admin = { id: a.user.id, token: await login(t.app, a.user.email) };
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    delete process.env.PAYOUT_ACCOUNT_COOLDOWN_HOURS;
    await t?.close();
  });

  /** A vendor with a payout account and `funds` available. */
  async function fundedVendor(funds = 50000) {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const acc = await http().put(`/api/v1/vendors/${shop.vendor.id}/payout-account`)
      .set('Authorization', `Bearer ${token}`).send({ bank_code: '058', account_number: '0123456789' });
    expect(acc.status).toBe(200);
    if (funds) await t.app.get(LedgerService).adjust(shop.vendor.id, funds, 'Opening balance', admin.id);
    return { shop, token, vendorId: shop.vendor.id as number };
  }
  const as = (token: string) => ({
    get: (u: string) => http().get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`),
    post: (u: string, body: any = {}) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body),
  });
  const available = async (v: { token: string; vendorId: number }) =>
    (await as(v.token).get(`/vendors/${v.vendorId}/balance`)).body.data.available;
  const webhook = (id: number) =>
    http().post('/api/v1/payments/flutterwave/webhook').set('verif-hash', 'x')
      .send({ event: 'transfer.completed', data: { id, status: 'whatever-the-body-says' } });

  it('validates requests: minimum, balance, one at a time, account needed', async () => {
    const v = await fundedVendor(5000);
    const req = (amount: number) => as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount });
    expect((await req(999)).status).toBe(400);
    expect((await req(5000.01)).status).toBe(400);

    const ok = await req(3000);
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ status: 'requested', amount: '3000.00', account_number: '******6789', bank_name: 'GTBank' });
    expect(await available(v)).toBe('2000.00');
    expect((await req(1000)).status).toBe(409);

    const noAccount = await makeProduct(t.sequelize);
    const naToken = await login(t.app, noAccount.owner.email);
    await t.app.get(LedgerService).adjust(noAccount.vendor.id, 5000, 'x', admin.id);
    expect((await as(naToken).post(`/vendors/${noAccount.vendor.id}/payouts`, { amount: 2000 })).status).toBe(400);
  });

  it('waits out the cooldown after the account changes', async () => {
    process.env.PAYOUT_ACCOUNT_COOLDOWN_HOURS = '24';
    try {
      const v = await fundedVendor(5000);
      const res = await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 2000 });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/changed recently/);
    } finally {
      process.env.PAYOUT_ACCOUNT_COOLDOWN_HOURS = '0';
    }
  });

  it('only the owner requests or cancels; cancelling gives the money back', async () => {
    const v = await fundedVendor(5000);
    const staff = await makeMember(t.sequelize, v.vendorId, ['finance:view']);
    const staffToken = await login(t.app, staff.email);
    expect((await as(staffToken).post(`/vendors/${v.vendorId}/payouts`, { amount: 2000 })).status).toBe(403);

    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 2000 })).body.data;
    expect((await as(staffToken).get(`/vendors/${v.vendorId}/payouts`)).body.data[0].id).toBe(p.id);
    expect((await as(staffToken).post(`/vendors/${v.vendorId}/payouts/${p.id}/cancel`)).status).toBe(403);

    const other = await fundedVendor(0);
    expect((await as(other.token).post(`/vendors/${other.vendorId}/payouts/${p.id}/cancel`)).status).toBe(404);

    const c = await as(v.token).post(`/vendors/${v.vendorId}/payouts/${p.id}/cancel`);
    expect(c.status).toBe(200);
    expect(c.body.data.status).toBe('cancelled');
    expect(await available(v)).toBe('5000.00');
    expect((await as(v.token).post(`/vendors/${v.vendorId}/payouts/${p.id}/cancel`)).status).toBe(409);
  });

  it('approve sends a transfer; the webhook marks it paid once', async () => {
    const v = await fundedVendor(20000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 15000 })).body.data;

    const listed = await as(admin.token).get('/admin/payouts');
    expect(listed.body.data.map((x: any) => x.id)).toContain(p.id);
    const detail = await as(admin.token).get(`/admin/payouts/${p.id}`);
    expect(detail.body.data).toMatchObject({ account_number_full: '0123456789', vendor_balance: { available: '5000.00' } });

    expect((await as(v.token).post(`/admin/payouts/${p.id}/approve`)).status).toBe(403);
    const ap = await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(ap.status).toBe(200);
    expect(ap.body.data.status).toBe('processing');
    expect(t.flutterwave.transfers.at(-1).input).toMatchObject({
      reference: p.reference, amount: 15000, currency: 'NGN', bankCode: '058', accountNumber: '0123456789',
    });
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/approve`)).status).toBe(409);
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/reject`, { reason: 'too late' })).status).toBe(409);

    const tr = t.flutterwave.settleTransfer('SUCCESSFUL');
    expect((await webhook(tr.id)).status).toBe(200);
    expect((await webhook(tr.id)).status).toBe(200);
    const done = (await as(v.token).get(`/vendors/${v.vendorId}/payouts`)).body.data[0];
    expect(done).toMatchObject({ id: p.id, status: 'paid' });
    expect(done.paid_at).toBeTruthy();
    expect(await available(v)).toBe('5000.00');
    const types = (await as(v.token).get(`/vendors/${v.vendorId}/ledger`)).body.data.map((e: any) => e.type);
    expect(types.filter((x: string) => x === 'payout_reversal')).toHaveLength(0);
  });

  it('a failed transfer returns the money (via refresh)', async () => {
    const v = await fundedVendor(10000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 10000 })).body.data;
    await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(await available(v)).toBe('0.00');
    t.flutterwave.settleTransfer('FAILED', 'Beneficiary account closed');
    const r = await as(admin.token).post(`/admin/payouts/${p.id}/refresh`);
    expect(r.body.data).toMatchObject({ status: 'failed', failure_reason: 'Beneficiary account closed' });
    expect(await available(v)).toBe('10000.00');
    // A late webhook for the same transfer changes nothing.
    await webhook(t.flutterwave.transfers.at(-1).id);
    expect(await available(v)).toBe('10000.00');
  });

  it('reject returns the money; refused transfers fail; unknown outcomes wait for the webhook', async () => {
    const v = await fundedVendor(10000);
    let p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 4000 })).body.data;
    const rj = await as(admin.token).post(`/admin/payouts/${p.id}/reject`, { reason: 'Verify recent orders first' });
    expect(rj.body.data).toMatchObject({ status: 'rejected', rejection_reason: 'Verify recent orders first' });
    expect(await available(v)).toBe('10000.00');

    p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 4000 })).body.data;
    t.flutterwave.failNextTransfer = new PaymentProviderError('refused', 400);
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/approve`)).body.data.status).toBe('failed');
    expect(await available(v)).toBe('10000.00');

    p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 4000 })).body.data;
    t.flutterwave.failNextTransfer = new PaymentProviderError('timeout', 502);
    const unk = await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(unk.body.data.status).toBe('processing');
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/refresh`)).status).toBe(409);
    // Flutterwave did take it; its webhook arrives with the transfer id.
    const tr = { id: 9999, reference: p.reference, status: 'SUCCESSFUL', amount: 4000, currency: 'NGN' };
    t.flutterwave.transfers.push(tr);
    await webhook(tr.id);
    const after = (await as(admin.token).get(`/admin/payouts/${p.id}`)).body.data;
    expect(after).toMatchObject({ status: 'paid', transfer_id: '9999' });
    expect(await available(v)).toBe('6000.00');
  });

  it('lists approval blockers and refuses to approve while any apply (FIN-5)', async () => {
    const v = await fundedVendor(20000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 15000 })).body.data;
    const row = async () => (await as(admin.token).get('/admin/payouts')).body.data.find((x: any) => x.id === p.id);
    expect(await row()).toMatchObject({ vendor: { id: v.vendorId, business_name: v.shop.vendor.business_name }, approval_blockers: [] });

    // A paid order of this vendor is cancelled: its refund is pending
    const { order, orders } = await paidOrder(t, { shop: v.shop });
    await orders.cancelOrder(order.id, 'Out of stock', 'vendor', null);
    expect((await row()).approval_blockers).toEqual([expect.stringMatching(/1 refund pending or processing/)]);
    const detail = (await as(admin.token).get(`/admin/payouts/${p.id}`)).body.data;
    expect(detail.approval_blockers).toHaveLength(1);
    const refused = await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/refund pending or processing/);
    expect(t.flutterwave.transfers.find((x: any) => x.reference === p.reference)).toBeUndefined();

    // The refund is sent; then a correction takes the balance below zero
    const refund = await (t.sequelize.models as any).RefundModel.findOne({ where: { order_id: order.id } });
    expect((await as(admin.token).post(`/admin/refunds/${refund.id}/process`)).body.data.status).toBe('completed');
    expect((await row()).approval_blockers).toEqual([]);
    await t.app.get(LedgerService).adjust(v.vendorId, -6000, 'Chargeback', admin.id);
    const low = await as(admin.token).post(`/admin/payouts/${p.id}/approve`);
    expect(low.status).toBe(409);
    expect(low.body.message).toMatch(/Insufficient available balance.*-1000\.00/);

    await t.app.get(LedgerService).adjust(v.vendorId, 1000, 'Correction', admin.id);
    expect((await as(admin.token).post(`/admin/payouts/${p.id}/approve`)).status).toBe(200);
    expect((await row())).toBeUndefined(); // no longer waiting for approval
    const processing = (await as(admin.token).get(`/admin/payouts/${p.id}`)).body.data;
    expect(processing.approval_blockers).toEqual([expect.stringMatching(/processing; only a requested payout/)]);
  });

  it('approval waits for a refund being created for the vendor, then refuses (review)', async () => {
    const mm = t.sequelize.models as any;
    const v = await fundedVendor(20000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 5000 })).body.data;
    const { order, orders } = await paidOrder(t, { shop: v.shop });

    // A refund for this vendor is being created (it holds the vendor lock, as cancelOrder does)
    const tx = await t.sequelize.transaction();
    await mm.VendorModel.findByPk(v.vendorId, { transaction: tx, lock: tx.LOCK.NO_KEY_UPDATE });
    await mm.RefundModel.create(
      { order_id: order.id, amount: '100.00', reason: 'admin_refund', status: 'pending', metadata: {} },
      { transaction: tx },
    );
    const approving = as(admin.token).post(`/admin/payouts/${p.id}/approve`).then((r) => r);
    await new Promise((r) => setTimeout(r, 400));
    await tx.commit();
    const res = await approving;
    expect(res.status).toBe(409);
    expect(t.flutterwave.transfers.find((x: any) => x.reference === p.reference)).toBeUndefined();

    // cancelOrder takes the vendor lock before it records its refund
    const hold = await t.sequelize.transaction();
    await mm.VendorModel.findByPk(v.vendorId, { transaction: hold, lock: hold.LOCK.NO_KEY_UPDATE });
    const { order: second } = await paidOrder(t, { shop: v.shop });
    let done = false;
    const cancelling = orders.cancelOrder(second.id, 'Out of stock', 'vendor', null).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    await hold.commit();
    await cancelling;
    expect(await mm.RefundModel.count({ where: { order_id: second.id } })).toBe(1);
  });

  it('an admin cannot approve a payout for their own vendor', async () => {
    const v = await fundedVendor(5000);
    const p = (await as(v.token).post(`/vendors/${v.vendorId}/payouts`, { amount: 2000 })).body.data;
    process.env.PLATFORM_ADMIN_USER_IDS = `${admin.id},${v.shop.owner.id}`;
    try {
      const res = await as(v.token).post(`/admin/payouts/${p.id}/approve`);
      expect(res.status).toBe(403);
      expect(t.flutterwave.transfers.find((x: any) => x.reference === p.reference)).toBeUndefined();
    } finally {
      process.env.PLATFORM_ADMIN_USER_IDS = String(admin.id);
    }
  });
});
