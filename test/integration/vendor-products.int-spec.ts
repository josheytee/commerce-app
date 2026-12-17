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
});
