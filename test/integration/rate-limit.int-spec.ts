import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer } from './fixtures';

describe('rate limits', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const saved = { ...process.env };

  let adminToken: string;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    // Signed in before any limit is lowered (a throttled IP stays blocked).
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterEach(() => {
    for (const k of ['RATE_LIMIT_PER_MINUTE', 'SENSITIVE_RATE_LIMIT_PER_MINUTE', 'API_CLIENT_RATE_LIMIT_PER_MINUTE']) {
      process.env[k] = saved[k];
    }
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  it('limits requests without a key per IP, with headers and Retry-After', async () => {
    process.env.RATE_LIMIT_PER_MINUTE = '5';
    for (let i = 0; i < 5; i++) {
      const res = await http().get('/api/v1/categories');
      expect(res.status).toBe(200);
      expect(res.headers['x-ratelimit-limit']).toBe('5');
    }
    const limited = await http().get('/api/v1/categories');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body.success).toBe(false);
  });

  it('webhooks are never limited', async () => {
    process.env.RATE_LIMIT_PER_MINUTE = '1';
    for (let i = 0; i < 4; i++) {
      const res = await http().post('/api/v1/payments/flutterwave/webhook').send({});
      expect(res.status).not.toBe(429);
    }
  });

  it('sign-in is limited strictly per IP', async () => {
    process.env.SENSITIVE_RATE_LIMIT_PER_MINUTE = '3';
    const attempt = () => http().post('/api/v1/auth/login').send({ email: 'nobody@example.test', password: 'Wrong-pass-1' });
    // beforeAll's admin sign-in was the first of the 3.
    for (let i = 0; i < 2; i++) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
    // Other routes are not affected by the sensitive limit.
    expect((await http().get('/api/v1/products')).status).toBe(200);
  });

  it("each API client has its own limit, which admins can set", async () => {
    const token = adminToken;
    const create = async (rate: number | null) =>
      (await http().post('/api/v1/admin/api-clients').set('Authorization', `Bearer ${token}`)
        .send({ name: `client ${rate}`, rate_limit_per_minute: rate })).body.data;
    const small = await create(3);
    const other = await create(null);

    const get = (key: string) => http().get('/api/v1/categories').set('X-Client-Key', key);
    for (let i = 0; i < 3; i++) expect((await get(small.secret_key)).status).toBe(200);
    expect((await get(small.secret_key)).status).toBe(429);
    // Another client, and the IP's keyless allowance, are unaffected.
    expect((await get(other.secret_key)).status).toBe(200);
  });

  it('API_CLIENT_RATE_LIMIT_PER_MINUTE sets the limit of keys without their own', async () => {
    const res = await http().post('/api/v1/admin/api-clients').set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'env default client', rate_limit_per_minute: null });
    const key = res.body.data.secret_key;
    process.env.API_CLIENT_RATE_LIMIT_PER_MINUTE = '2';
    const get = () => http().get('/api/v1/categories').set('X-Client-Key', key);
    expect((await get()).status).toBe(200);
    expect((await get()).status).toBe(200);
    expect((await get()).status).toBe(429);
  });
});
