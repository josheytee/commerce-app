import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct, paidOrder } from './fixtures';

// Smallest valid PNG (1x1).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('stores, sections and branding', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const section = (storeId: number, name: string) =>
    m().SectionModel.create({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random()}`, store_id: storeId });

  describe('sections', () => {
    it("can't be moved into another vendor's store", async () => {
      const mine = await makeProduct(t.sequelize);
      const theirs = await makeProduct(t.sequelize);
      const s = await section(mine.store.id, 'Shoes');
      const token = await login(t.app, mine.owner.email);

      const res = await http()
        .patch(`/api/v1/vendors/${mine.vendor.id}/stores/${mine.store.id}/sections/${s.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Sneakers', store_id: theirs.store.id });
      expect(res.status).toBe(200);
      const after = await m().SectionModel.findByPk(s.id);
      expect(after.name).toBe('Sneakers');
      expect(after.store_id).toBe(mine.store.id);
    });

    it("refuses a parent section from another store", async () => {
      const mine = await makeProduct(t.sequelize);
      const theirs = await makeProduct(t.sequelize);
      const s = await section(mine.store.id, 'Bags');
      const foreign = await section(theirs.store.id, 'Hats');
      const token = await login(t.app, mine.owner.email);
      const base = `/api/v1/vendors/${mine.vendor.id}/stores/${mine.store.id}/sections`;

      const patch = await http().patch(`${base}/${s.id}`).set('Authorization', `Bearer ${token}`).send({ parent_id: foreign.id });
      expect(patch.status).toBe(400);
      const create = await http().post(base).set('Authorization', `Bearer ${token}`).send({ name: 'Totes', slug: `totes-${Date.now()}`, parent_id: foreign.id });
      expect(create.status).toBe(400);
      const self = await http().patch(`${base}/${s.id}`).set('Authorization', `Bearer ${token}`).send({ parent_id: s.id });
      expect(self.status).toBe(400);
    });

    it('is not deleted while products are in it', async () => {
      const shop = await makeProduct(t.sequelize);
      const full = await section(shop.store.id, 'Full');
      const empty = await section(shop.store.id, 'Empty');
      await m().ProductModel.update({ section_id: full.id }, { where: { id: shop.product.id } });
      const token = await login(t.app, shop.owner.email);
      const base = `/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/sections`;

      const refused = await http().delete(`${base}/${full.id}`).set('Authorization', `Bearer ${token}`);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toMatch(/1 product/);
      expect(await m().SectionModel.findByPk(full.id)).toBeTruthy();

      const ok = await http().delete(`${base}/${empty.id}`).set('Authorization', `Bearer ${token}`);
      expect(ok.status).toBe(200);
      expect(await m().SectionModel.findByPk(empty.id)).toBeNull();
    });
  });

  it("a store with unfinished orders can't be closed", async () => {
    const { shop } = await paidOrder(t);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .delete(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/1 unfinished order/);
    expect(await m().StoreModel.findByPk(shop.store.id)).toBeTruthy();
  });

  it('a store with no open orders closes', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .delete(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(await m().StoreModel.findByPk(shop.store.id)).toBeNull();
  });

  it('a new logo replaces the old one', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const upload = () =>
      http()
        .post(`/api/v1/vendors/${shop.vendor.id}/logo`)
        .set('Authorization', `Bearer ${token}`)
        .attach('logo', PNG, { filename: 'logo.png', contentType: 'image/png' });

    await upload();
    const second = await upload();
    expect(second.status).toBeLessThan(300);
    const logos = await m().MediaModel.findAll({ where: { entity_type: 'vendor', entity_id: shop.vendor.id, type: 'vendor_logo' } });
    expect(logos.map((l: any) => l.id)).toEqual([second.body.data.id]);

    const profile = await http().get(`/api/v1/vendors/${shop.vendor.id}`);
    expect(profile.body.data.logo?.id).toBe(second.body.data.id);
  });
});
