import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { isNewProduct } from 'src/modules/storefront/products/product-format.abstract';

describe('wishlist and product card fields', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const shopper = async () => {
    const c = await makeCustomer(t.sequelize);
    const token = await login(t.app, c.user.email);
    const as = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return { ...c, as };
  };

  it('needs a signed-in customer', async () => {
    expect((await http().get('/api/v1/wishlist/ids')).status).toBe(401);
    expect((await http().put('/api/v1/wishlist/1')).status).toBe(401);
  });

  it('saves, lists and removes products, idempotently', async () => {
    const me = await shopper();
    const a = await makeProduct(t.sequelize, { stock: 3 });
    const b = await makeProduct(t.sequelize);

    for (const id of [a.product.id, a.product.id, b.product.id]) {
      const res = await me.as(http().put(`/api/v1/wishlist/${id}`));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ product_id: id, saved: true });
    }
    expect(await m().WishlistItemModel.count({ where: { customer_id: me.customer.id } })).toBe(2);

    // Newest first
    const ids = await me.as(http().get('/api/v1/wishlist/ids'));
    expect(ids.body.data.product_ids).toEqual([b.product.id, a.product.id]);

    // Pages of product list items, with what a card needs
    const page1 = await me.as(http().get('/api/v1/wishlist').query({ limit: 1 }));
    expect(page1.status).toBe(200);
    expect(page1.body.data.map((p: any) => p.id)).toEqual([b.product.id]);
    expect(page1.body.meta.pagination).toMatchObject({ totalItems: 2, totalPages: 2, hasNextPage: true });
    const page2 = await me.as(http().get('/api/v1/wishlist').query({ limit: 1, page: 2 }));
    expect(page2.body.data[0]).toMatchObject({ id: a.product.id, in_stock: true, available_quantity: 3, default_variant_id: a.variant.id });
    expect(page2.body.data[0].variants).toEqual([]);

    for (let i = 0; i < 2; i++) {
      const res = await me.as(http().delete(`/api/v1/wishlist/${a.product.id}`));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ product_id: a.product.id, saved: false });
    }
    expect((await me.as(http().get('/api/v1/wishlist/ids'))).body.data.product_ids).toEqual([b.product.id]);
  });

  it('keeps each customer\'s list to themselves', async () => {
    const me = await shopper();
    const other = await shopper();
    const p = await makeProduct(t.sequelize);
    await me.as(http().put(`/api/v1/wishlist/${p.product.id}`));
    expect((await other.as(http().get('/api/v1/wishlist/ids'))).body.data.product_ids).toEqual([]);
    // Removing it from someone else's list does nothing to mine
    await other.as(http().delete(`/api/v1/wishlist/${p.product.id}`));
    expect((await me.as(http().get('/api/v1/wishlist/ids'))).body.data.product_ids).toEqual([p.product.id]);
  });

  it('only saves products the storefront shows, and hides ones that stop being shown', async () => {
    const me = await shopper();
    const draft = await makeProduct(t.sequelize);
    await draft.product.update({ status: 'draft' });
    expect((await me.as(http().put(`/api/v1/wishlist/${draft.product.id}`))).status).toBe(404);
    expect((await me.as(http().put('/api/v1/wishlist/99999999'))).status).toBe(404);

    const p = await makeProduct(t.sequelize);
    await me.as(http().put(`/api/v1/wishlist/${p.product.id}`));
    await p.vendor.update({ status: 'suspended' }, { validate: false });
    const hidden = await me.as(http().get('/api/v1/wishlist'));
    expect(hidden.body.data).toEqual([]);
    expect(hidden.body.meta.pagination.totalItems).toBe(0);

    // It comes back when the vendor sells again
    await p.vendor.update({ status: 'active' }, { validate: false });
    expect((await me.as(http().get('/api/v1/wishlist/ids'))).body.data.product_ids).toEqual([p.product.id]);
  });

  it('product lists send the second image, the publish date and whether the product is new', async () => {
    const shop = await makeProduct(t.sequelize);
    const old = await makeProduct(t.sequelize);
    const published = new Date(Date.now() - 2 * 86_400_000);
    await shop.product.update({ published_at: published });
    await old.product.update({ published_at: new Date(Date.now() - 60 * 86_400_000) });
    for (const [url, is_primary, sort_order] of [['https://cdn.test/b.jpg', false, 2], ['https://cdn.test/a.jpg', true, 5], ['https://cdn.test/c.jpg', false, 9]] as const) {
      await m().MediaModel.create(
        { url, type: 'product_image', entity_type: 'product', entity_id: shop.product.id, is_primary, sort_order },
        { validate: false },
      );
    }

    const res = await http().get('/api/v1/products').query({ vendorId: shop.vendor.id });
    expect(res.body.data[0]).toMatchObject({
      featured_image: 'https://cdn.test/a.jpg',
      secondary_image: 'https://cdn.test/b.jpg',
      is_new: true,
    });
    expect(new Date(res.body.data[0].published_at).getTime()).toBe(published.getTime());

    const other = (await http().get('/api/v1/products').query({ vendorId: old.vendor.id })).body.data[0];
    expect(other).toMatchObject({ secondary_image: null, is_new: false });
  });

  it("shows the cheapest variant's previous price, in lists and on the product page", async () => {
    const shop = await makeProduct(t.sequelize, { price: 5000 });
    await shop.variant.update({ compare_at_price: 6000 });
    await m().ProductVariantModel.create({
      product_id: shop.product.id, vendor_id: shop.vendor.id, store_id: shop.store.id,
      sku: `SKU-big-${shop.product.id}`, price: 10000, compare_at_price: 20000, weight: 1,
    }, { validate: false });
    await shop.product.update({ min_variant_price: 5000, max_variant_price: 10000 });

    const [listed] = (await http().get('/api/v1/products').query({ vendorId: shop.vendor.id })).body.data;
    // Not "₦5,000, was ₦20,000, -75%": that saving belongs to the other variant
    expect(listed).toMatchObject({ price: 5000, compare_at_price: 6000, discount_percentage: 17 });

    const page = (await http().get(`/api/v1/products/slug/${shop.product.slug}`)).body.data;
    expect(page).toMatchObject({ price: 5000, compare_at_price: 6000, discount_percentage: 17 });

    // Only the dearer variant is reduced: no sale price on the card
    await shop.variant.update({ compare_at_price: null });
    const [plain] = (await http().get('/api/v1/products').query({ vendorId: shop.vendor.id })).body.data;
    expect(plain.discount_percentage).toBe(0);
    expect(plain.compare_at_price ?? null).toBeNull();
  });

  it('counts a product as new for NEW_PRODUCT_DAYS', () => {
    const now = Date.parse('2026-12-20T12:00:00Z');
    expect(isNewProduct('2026-12-10T12:00:00Z', now)).toBe(true);
    expect(isNewProduct('2026-12-06T11:00:00Z', now)).toBe(false);
    expect(isNewProduct(null, now)).toBe(false);
    expect(isNewProduct('2026-12-25T00:00:00Z', now)).toBe(false); // scheduled, not out yet
    process.env.NEW_PRODUCT_DAYS = '3';
    expect(isNewProduct('2026-12-16T12:00:00Z', now)).toBe(false);
    delete process.env.NEW_PRODUCT_DAYS;
  });
});
