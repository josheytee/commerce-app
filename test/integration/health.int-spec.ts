/** P0-5: the host's health check. */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';

describe('GET /api/health', () => {
  let t: TestApp;
  const saved = process.env.REQUIRE_CLIENT_KEY;

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    process.env.REQUIRE_CLIENT_KEY = saved;
    await t?.close();
  });

  it('says the API and database are up, with no client key and no auth', async () => {
    process.env.REQUIRE_CLIENT_KEY = 'true';
    for (const path of ['/api/health', '/api/v1/health']) {
      const res = await request(t.app.getHttpServer()).get(path);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'ok', database: 'ok' });
      expect(Array.isArray(res.body.data.jobs)).toBe(true);
    }
    // Other routes still need the key.
    expect((await request(t.app.getHttpServer()).get('/api/v1/products')).status).toBe(401);
  });

  it('answers 503 when the database is unreachable', async () => {
    const spy = jest.spyOn(t.sequelize, 'query').mockRejectedValueOnce(new Error('connection refused'));
    const res = await request(t.app.getHttpServer()).get('/api/health');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('connection refused');
  });
});
