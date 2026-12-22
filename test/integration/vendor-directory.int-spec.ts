import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { makeProduct } from './fixtures';

// WF-6 / contract C5: GET /vendors boolean filters are true only for the
// literal 'true'; ratings accept decimals 0-5.
describe('vendor directory filters', () => {
  let t: TestApp;
  const list = (query: Record<string, any>) =>
    request(t.app.getHttpServer()).get('/api/v1/vendors').query({ limit: 100, ...query });

  beforeAll(async () => {
    t = await startTestApp();
    await makeProduct(t.sequelize);
    await makeProduct(t.sequelize);
  });
  afterAll(async () => t?.close());

  it("treats 'false' as false (the storefront's default query)", async () => {
    const all = await list({});
    expect(all.status).toBe(200);
    expect(all.body.data.length).toBeGreaterThanOrEqual(2);

    const res = await list({ bestSellers: 'false', newVendors: 'false', isFeatured: 'false', featured: 'false', mostActive: 'false' });
    expect(res.status).toBe(200);
    expect(res.body.data.map((v: any) => v.id).sort()).toEqual(all.body.data.map((v: any) => v.id).sort());
  });

  it("applies a filter for 'true' and refuses other values", async () => {
    // Vendors created now are new: newVendors=true keeps them
    const res = await list({ newVendors: 'true' });
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    expect((await list({ newVendors: 'yes' })).status).toBe(400);
  });

  it('accepts decimal ratings between 0 and 5', async () => {
    const ok = await list({ minRating: '0.5', maxRating: '4.5' });
    expect(ok.status).toBe(200);
    expect((await list({ minRating: '0' })).status).toBe(200);
    expect((await list({ minRating: '5.5' })).status).toBe(400);
    expect((await list({ maxRating: '-1' })).status).toBe(400);
    expect((await list({ minRating: 'abc' })).status).toBe(400);
  });
});
