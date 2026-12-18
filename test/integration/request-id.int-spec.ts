import * as request from 'supertest';
import { startTestApp, TestApp } from './app';

describe('request ids', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  it('gives every response an id and puts it in error bodies', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/products/999999');
    expect(res.status).toBe(404);
    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.meta.requestId).toBe(id);
  });

  it("keeps a caller's id if it is plain, replaces it otherwise", async () => {
    const kept = await request(t.app.getHttpServer()).get('/api/products').set('X-Request-Id', 'edge-abc12345');
    expect(kept.headers['x-request-id']).toBe('edge-abc12345');
    const replaced = await request(t.app.getHttpServer())
      .get('/api/products')
      .set('X-Request-Id', 'bad id <script>');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
