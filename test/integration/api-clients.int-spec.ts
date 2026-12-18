import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';

describe('API clients (client keys)', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    delete process.env.REQUIRE_CLIENT_KEY;
    await t?.close();
  });

  async function vendorClient(origins: string[] = ['https://shop.example.com']) {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .post(`/api/v1/vendors/${shop.vendor.id}/api-clients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'My storefront', allowed_origins: origins });
    expect(res.status).toBe(201);
    return { shop, token, client: res.body.data };
  }

  it('a vendor owner creates a client; the secret is shown once and stored only as a hash', async () => {
    const { shop, token, client } = await vendorClient(['https://Shop.Example.com/']);
    expect(client.publishable_key).toMatch(/^pk_/);
    expect(client.secret_key).toMatch(/^sk_/);
    expect(client.allowed_origins).toEqual(['https://shop.example.com']);
    expect(client.vendor_id).toBe(shop.vendor.id);

    const list = await http().get(`/api/v1/vendors/${shop.vendor.id}/api-clients`).set('Authorization', `Bearer ${token}`);
    expect(list.body.data[0].secret_key).toBeUndefined();
    expect(list.body.data[0].secret_key_hint).toBe(`sk_…${client.secret_key.slice(-4)}`);
    expect(JSON.stringify(list.body)).not.toContain('secret_key_hash');

    const row = await (t.sequelize.models as any).ApiClientModel.findByPk(client.id);
    expect(row.secret_key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row.toJSON())).not.toContain(client.secret_key);
  });

  it('rejects bad origins, other vendors and unverified vendors', async () => {
    const { shop, token } = await vendorClient();
    const bad = await http()
      .post(`/api/v1/vendors/${shop.vendor.id}/api-clients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'x1', allowed_origins: ['http://shop.example.com/path'] });
    expect(bad.status).toBe(400);

    const other = await makeProduct(t.sequelize);
    const otherToken = await login(t.app, other.owner.email);
    const denied = await http().get(`/api/v1/vendors/${shop.vendor.id}/api-clients`).set('Authorization', `Bearer ${otherToken}`);
    expect([403, 404]).toContain(denied.status);

    const pending = await makeProduct(t.sequelize);
    await pending.vendor.update({ status: 'pending' });
    const pendingToken = await login(t.app, pending.owner.email);
    const refused = await http()
      .post(`/api/v1/vendors/${pending.vendor.id}/api-clients`)
      .set('Authorization', `Bearer ${pendingToken}`)
      .send({ name: 'Too early' });
    expect(refused.status).toBe(403);
  });

  it('checks keys and browser origins', async () => {
    const { client } = await vendorClient();
    const get = (key: string, origin?: string) => {
      const req = http().get('/api/v1/categories').set('X-Client-Key', key);
      return origin ? req.set('Origin', origin) : req;
    };

    expect((await get('pk_doesnotexist')).status).toBe(401);
    expect((await get('nonsense')).status).toBe(401);

    const allowed = await get(client.publishable_key, 'https://shop.example.com');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://shop.example.com');

    const wrongOrigin = await get(client.publishable_key, 'https://evil.example.com');
    expect(wrongOrigin.status).toBe(403);
    expect(wrongOrigin.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');

    expect((await get(client.publishable_key)).status).toBe(200); // server or app: no Origin
    expect((await get(client.secret_key)).status).toBe(200);
    const leaked = await get(client.secret_key, 'https://shop.example.com');
    expect(leaked.status).toBe(403);
    expect(leaked.body.errorCode).toBe('SECRET_KEY_IN_BROWSER');
  });

  it('rotating the secret and revoking take effect at once', async () => {
    const { shop, token, client } = await vendorClient();
    const base = `/api/v1/vendors/${shop.vendor.id}/api-clients/${client.id}`;
    expect((await http().get('/api/v1/categories').set('X-Client-Key', client.secret_key)).status).toBe(200);

    const rotated = await http().post(`${base}/rotate-secret`).set('Authorization', `Bearer ${token}`);
    expect(rotated.status).toBe(201);
    expect((await http().get('/api/v1/categories').set('X-Client-Key', client.secret_key)).status).toBe(401);
    expect((await http().get('/api/v1/categories').set('X-Client-Key', rotated.body.data.secret_key)).status).toBe(200);

    expect((await http().delete(base).set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await http().get('/api/v1/categories').set('X-Client-Key', client.publishable_key)).status).toBe(401);
  });

  it("a suspended vendor's keys stop working", async () => {
    const { shop, client } = await vendorClient();
    expect((await http().get('/api/v1/categories').set('X-Client-Key', client.publishable_key)).status).toBe(200);
    const suspended = await http()
      .post(`/api/v1/admin/vendors/${shop.vendor.id}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Chargebacks' });
    expect(suspended.status).toBe(200);
    expect((await http().get('/api/v1/categories').set('X-Client-Key', client.publishable_key)).status).toBe(401);
  });

  it('platform admins manage platform clients', async () => {
    const created = await http()
      .post('/api/v1/admin/api-clients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Ojalanta storefront', allowed_origins: ['https://ojalanta.example'], rate_limit_per_minute: 1200 });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ vendor_id: null, rate_limit_per_minute: 1200 });

    const all = await http().get('/api/v1/admin/api-clients').set('Authorization', `Bearer ${adminToken}`);
    expect(all.body.data.map((c: any) => c.id)).toContain(created.body.data.id);

    const shop = await makeProduct(t.sequelize);
    const vendorToken = await login(t.app, shop.owner.email);
    expect((await http().get('/api/v1/admin/api-clients').set('Authorization', `Bearer ${vendorToken}`)).status).toBe(403);
  });

  it('with REQUIRE_CLIENT_KEY, requests need a key except third-party webhooks', async () => {
    const { client } = await vendorClient();
    process.env.REQUIRE_CLIENT_KEY = 'true';
    try {
      const none = await http().get('/api/v1/categories');
      expect(none.status).toBe(401);
      expect(none.body.errorCode).toBe('CLIENT_KEY_REQUIRED');
      expect((await http().get('/api/v1/categories').set('X-Client-Key', client.publishable_key)).status).toBe(200);
      const webhook = await http().post('/api/v1/payments/flutterwave/webhook').send({});
      expect(webhook.body.errorCode).not.toBe('CLIENT_KEY_REQUIRED');
    } finally {
      delete process.env.REQUIRE_CLIENT_KEY;
    }
  });
});
