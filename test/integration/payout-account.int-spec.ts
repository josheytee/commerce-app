import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeMember, makeProduct } from './fixtures';

describe('vendor payout account', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const url = (vendorId: number) => `/api/v1/vendors/${vendorId}/payout-account`;

  it('lists banks to signed-in users', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await http().get('/api/v1/payout-banks').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((b: any) => b.code)).toEqual(['044', '058']);
    expect((await http().get('/api/v1/payout-banks')).status).toBe(401);
  });

  it('sets the account with the bank-resolved name, masked, audited', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    expect((await http().get(url(shop.vendor.id)).set('Authorization', `Bearer ${token}`)).body.data.account).toBeNull();

    const res = await http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${token}`)
      .send({ bank_code: '058', account_number: '0123456789' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      bank_name: 'GTBank', account_number: '******6789', account_name: 'ADA LOVELACE STORES', currency: 'NGN',
    });
    const usableIn = new Date(res.body.data.usable_from).getTime() - new Date(res.body.data.changed_at).getTime();
    expect(usableIn).toBe(24 * 3600_000);
    expect(JSON.stringify(res.body)).not.toContain('0123456789');

    const audit = await (t.sequelize.models as any).AuditLogModel.findOne({ where: { action: 'vendor.payout_account', entity_id: shop.vendor.id } });
    expect(audit.new_values).toMatchObject({ account_number: '******6789' });

    // Re-saving the same account keeps the cooldown and adds no audit entry.
    const again = await http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${token}`)
      .send({ bank_code: '058', account_number: '0123456789' });
    expect(again.body.data.changed_at).toBe(res.body.data.changed_at);
    expect(await (t.sequelize.models as any).AuditLogModel.count({ where: { action: 'vendor.payout_account', entity_id: shop.vendor.id } })).toBe(1);
  });

  it('rejects accounts the bank does not know, and unknown banks', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const put = (body: any) => http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${token}`).send(body);
    expect((await put({ bank_code: '058', account_number: '9999999999' })).status).toBe(400);
    expect((await put({ bank_code: '999', account_number: '0123456789' })).status).toBe(400);
    expect((await put({ bank_code: '058', account_number: '12345' })).status).toBe(400);
  });

  it('only the owner can change it; finance staff can only see it', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await login(t.app, shop.owner.email);
    await http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${owner}`).send({ bank_code: '058', account_number: '0123456789' });

    const staff = await makeMember(t.sequelize, shop.vendor.id, ['finance:view']);
    const staffToken = await login(t.app, staff.email);
    const seen = await http().get(url(shop.vendor.id)).set('Authorization', `Bearer ${staffToken}`);
    expect(seen.status).toBe(200);
    expect(seen.body.data.account.account_number).toBe('******6789');
    expect((await http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${staffToken}`)
      .send({ bank_code: '044', account_number: '0123456789' })).status).toBe(403);

    const other = await makeProduct(t.sequelize);
    const otherToken = await login(t.app, other.owner.email);
    expect((await http().put(url(shop.vendor.id)).set('Authorization', `Bearer ${otherToken}`)
      .send({ bank_code: '044', account_number: '0123456789' })).status).toBe(404);
  });
});
