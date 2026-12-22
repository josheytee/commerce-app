import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct } from './fixtures';

// WF-11: GET vendors/:vendorId/products/search ignored vendorId and returned
// every vendor's products (drafts and cost price included). It is removed.
describe('vendor product search (removed)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  it("never returns another vendor's products", async () => {
    const mine = await makeProduct(t.sequelize);
    const other = await makeProduct(t.sequelize);
    await other.product.update({ status: 'draft', cost_price: 1234 } as any);
    const token = await login(t.app, mine.owner.email);

    for (const query of [{}, { attributes: '' }]) {
      const res = await request(t.app.getHttpServer())
        .get(`/api/v1/vendors/${mine.vendor.id}/products/search`)
        .query(query)
        .set('Authorization', `Bearer ${token}`);

      // 'search' is now read as a product id: the guard refuses it as invalid
      expect(res.status).toBe(400);
      expect(res.body.data ?? null).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain(other.product.name);
    }
  });
});
