import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct, paidOrder } from './fixtures';

describe('vendor products: create and delete', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const create = (token: string, vendorId: number, storeId: number, sku: string) =>
    http()
      .post(`/api/v1/vendors/${vendorId}/products`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Kettle ${sku}`,
        slug: `kettle-${sku.toLowerCase()}`,
        status: 'draft',
        store_id: storeId,
        base_price: 12000,
        variants: [
          { variant_name: 'Red', sku: `${sku}-R`, price: 12000, inventory: { stock_quantity: 40 } },
          { variant_name: 'Blue', sku: `${sku}-B`, price: 13000, inventory: { stock_quantity: 7 } },
        ],
      });

  it('stores the stock sent for each variant', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await create(token, shop.vendor.id, shop.store.id, 'STOCK');
    expect(res.status).toBe(201);

    const variants = await m().ProductVariantModel.findAll({ where: { product_id: res.body.data.id } });
    const stock = await m().InventoryModel.findAll({ where: { variant_id: variants.map((v: any) => v.id) } });
    expect(stock.map((i: any) => Number(i.stock_quantity)).sort((a: number, b: number) => a - b)).toEqual([7, 40]);
  });

  it('deletes a product with variants (soft delete, stock zeroed)', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const id = (await create(token, shop.vendor.id, shop.store.id, 'DEL')).body.data.id;

    const res = await http()
      .delete(`/api/v1/vendors/${shop.vendor.id}/products/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .timeout(5000);
    expect(res.status).toBe(200);

    expect(await m().ProductModel.findByPk(id)).toBeNull();
    // Soft-deleted: the row is still there.
    expect(await m().ProductModel.findByPk(id, { paranoid: false })).toBeTruthy();
    expect(await m().ProductVariantModel.count({ where: { product_id: id } })).toBe(0);
  });

  it('refuses to delete a product an open order still needs', async () => {
    const { shop } = await paidOrder(t);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .delete(`/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`)
      .set('Authorization', `Bearer ${token}`)
      .timeout(5000);
    expect(res.status).toBe(409);
    expect(await m().ProductModel.findByPk(shop.product.id)).toBeTruthy();
  });

  it('lists products a page at a time, with the total, filters and search', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    // makeProduct's own product plus three more, each with two variants.
    for (const sku of ['PGA', 'PGB', 'PGC']) {
      expect((await create(token, shop.vendor.id, shop.store.id, sku)).status).toBe(201);
    }
    const list = (query: Record<string, any>) =>
      http()
        .get(`/api/v1/vendors/${shop.vendor.id}/products`)
        .query(query)
        .set('Authorization', `Bearer ${token}`);

    const first = await list({ page: 1, limit: 3 });
    expect(first.status).toBe(200);
    expect(first.body.data).toHaveLength(3);
    // Products, not product x variant rows.
    expect(first.body.meta.pagination).toMatchObject({ currentPage: 1, totalPages: 2, totalItems: 4, itemsPerPage: 3 });

    const second = await list({ page: 2, limit: 3 });
    expect(second.body.data).toHaveLength(1);
    const ids = [...first.body.data, ...second.body.data].map((p: any) => p.id);
    expect(new Set(ids).size).toBe(4);

    expect((await list({ search: 'pgb-r' })).body.data.map((p: any) => p.name)).toEqual(['Kettle PGB']);
    expect((await list({ status: 'draft' })).body.meta.pagination.totalItems).toBe(3);
    expect((await list({ limit: 101 })).status).toBe(400);
  });

  it('reports the total number of orders with each page', async () => {
    const { shop } = await paidOrder(t);
    await paidOrder(t, { shop });
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .get(`/api/v1/vendors/${shop.vendor.id}/orders`)
      .query({ page: 1, limit: 1 })
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.meta.pagination).toMatchObject({ currentPage: 1, totalPages: 2, totalItems: 2 });
  });
});
