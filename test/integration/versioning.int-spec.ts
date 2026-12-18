import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { makeProduct } from './fixtures';

describe('API versioning', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  it('serves every route under /api/v1', async () => {
    const shop = await makeProduct(t.sequelize);
    const res = await request(t.app.getHttpServer()).get(`/api/v1/products/${shop.product.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.deprecation).toBeUndefined();
    const login = await request(t.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: shop.owner.email, password: 'wrong-password-1' });
    expect(login.status).toBe(401);
  });

  it('keeps unversioned /api paths working but marks them deprecated', async () => {
    const shop = await makeProduct(t.sequelize);
    const res = await request(t.app.getHttpServer()).get(`/api/products/${shop.product.id}?x=1`);
    expect(res.status).toBe(200);
    expect(res.headers.deprecation).toBe('true');
    expect(res.headers.link).toBe(`</api/v1/products/${shop.product.id}>; rel="successor-version"`);
  });

  it('does not invent other versions', async () => {
    expect((await request(t.app.getHttpServer()).get('/api/v2/products')).status).toBe(404);
  });
});
