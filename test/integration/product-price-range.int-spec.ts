/**
 * The product's stored price range (min/max_variant_price, the "from … to …"
 * Shop Admin and the storefront show) follows every edit of the variants:
 * a price change and a removed variant, not only a new variant.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct } from './fixtures';

describe('product price range follows variant edits', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  async function shop() {
    const s = await makeProduct(t.sequelize, { price: 1000, stock: 5 });
    const token = await login(t.app, s.owner.email);
    const edit = (variants: any[]) =>
      http()
        .patch(`/api/v1/vendors/${s.vendor.id}/products/${s.product.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ variants });
    const range = async () => {
      const p = await m().ProductModel.findByPk(s.product.id);
      return [Number(p.min_variant_price), Number(p.max_variant_price)];
    };
    return { ...s, edit, range };
  }

  it('a new price replaces the old one in the range', async () => {
    const s = await shop();
    expect((await s.edit([{ id: s.variant.id, sku: s.variant.sku, price: 2500 }])).status).toBe(200);
    expect(await s.range()).toEqual([2500, 2500]);
  });

  it('adding, repricing and removing variants: the range is always the live variants', async () => {
    const s = await shop();
    const added = await s.edit([
      { id: s.variant.id, sku: s.variant.sku, price: 1000 },
      { sku: `BIG-${s.vendor.id}`, price: 9000 },
    ]);
    expect(added.status).toBe(200);
    expect(await s.range()).toEqual([1000, 9000]);
    const big = (await m().ProductVariantModel.findAll({ where: { product_id: s.product.id } }))
      .find((v: any) => v.id !== s.variant.id);

    // Reprice the dear one
    expect((await s.edit([
      { id: s.variant.id, sku: s.variant.sku, price: 1000 },
      { id: big.id, sku: big.sku, price: 4000 },
    ])).status).toBe(200);
    expect(await s.range()).toEqual([1000, 4000]);

    // Remove the cheap one
    expect((await s.edit([{ id: big.id, sku: big.sku, price: 4000 }])).status).toBe(200);
    expect(await s.range()).toEqual([4000, 4000]);
  });

  it('the backfill migration repairs a stale range', async () => {
    const s = await shop();
    await m().ProductModel.update({ min_variant_price: 1, max_variant_price: 99999 }, { where: { id: s.product.id } });
    const migration = require('src/infrastructure/database/migrations/20261231000003-refresh-product-price-range.js');
    await migration.up(t.sequelize.getQueryInterface());
    expect(await s.range()).toEqual([1000, 1000]);
  });
});
