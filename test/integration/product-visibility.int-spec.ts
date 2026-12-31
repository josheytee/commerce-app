import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import {
  deliver,
  login,
  makeCustomer,
  makeMember,
  makeProduct,
  paidOrder,
} from './fixtures';

/**
 * Show / hide: a vendor hides a product without unpublishing it. Hidden
 * products leave every public route, stay the vendor's to see and change,
 * and existing orders, stock and reviews are untouched.
 */
describe('product visibility (show / hide)', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;
  const http = () => request(t.app.getHttpServer()) as any;

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  async function shop() {
    const s = await makeProduct(t.sequelize, { stock: 50 });
    await s.product.update({ is_featured: true, published_at: new Date() });
    const token = await login(t.app, s.owner.email);
    const call = (
      method: 'get' | 'post' | 'patch',
      url: string,
      body?: any,
    ) => {
      const r = http()
        [method](`/api/v1${url}`)
        .set('Authorization', `Bearer ${token}`);
      return body ? r.send(body) : r;
    };
    return { ...s, token, call, base: `/vendors/${s.vendor.id}/products` };
  }

  /** Every public route that lists or shows products: is this product on it? */
  async function publiclyVisible(
    s: Awaited<ReturnType<typeof shop>>,
  ): Promise<Record<string, boolean>> {
    const id = s.product.id;
    const listed = async (url: string, query: Record<string, unknown> = {}) => {
      const res = await http().get(url).query(query);
      expect(res.status).toBe(200);
      return (res.body.data ?? []).some((p: any) => p.id === id);
    };
    const one = async (url: string) => (await http().get(url)).status === 200;
    return {
      list: await listed('/api/v1/products', { vendorId: s.vendor.id }),
      search: await listed('/api/v1/products', { search: s.product.name }),
      store: await listed('/api/v1/products', { storeId: s.store.id }),
      featured: await listed('/api/v1/products/featured', {
        vendorId: s.vendor.id,
      }),
      newArrivals: await listed('/api/v1/products/new-arrivals', {
        vendorId: s.vendor.id,
      }),
      bestSellers: await listed('/api/v1/products/best-sellers', {
        vendorId: s.vendor.id,
      }),
      mostPopular: await listed('/api/v1/products/most-popular', {
        vendorId: s.vendor.id,
      }),
      byId: await one(`/api/v1/products/${id}`),
      bySlug: await one(`/api/v1/products/slug/${s.product.slug}`),
    };
  }

  it('hides a published product without unpublishing it, and shows it again without the publish checks', async () => {
    const s = await shop();
    const before = await m().ProductModel.findByPk(s.product.id);
    expect(Object.values(await publiclyVisible(s)).every(Boolean)).toBe(true);

    const hide = await s.call('patch', `${s.base}/${s.product.id}`, {
      is_active: false,
    });
    expect(hide.status).toBe(200);
    expect(hide.body.data.is_active).toBe(false);
    const hidden = await m().ProductModel.findByPk(s.product.id);
    expect(hidden.is_active).toBe(false);
    expect(hidden.status).toBe('published');
    expect(hidden.published_at?.getTime()).toBe(before.published_at?.getTime());

    // Gone from every public route
    const where = await publiclyVisible(s);
    expect(Object.entries(where).filter(([, v]) => v)).toEqual([]);

    // The fixture product has no image, so the publish checks would refuse it:
    // showing it again doesn't run them.
    const show = await s.call('patch', `${s.base}/${s.product.id}`, {
      is_active: true,
    });
    expect(show.status).toBe(200);
    const shown = await m().ProductModel.findByPk(s.product.id);
    expect(shown.is_active).toBe(true);
    expect(shown.status).toBe('published');
    expect(Object.values(await publiclyVisible(s)).every(Boolean)).toBe(true);
  });

  it('a hidden product stays the vendor’s: detail, the Hidden filter and the summary count', async () => {
    const s = await shop();
    await s.call('patch', `${s.base}/${s.product.id}`, { is_active: false });

    const mine = await s.call('get', `${s.base}/${s.product.id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.is_active).toBe(false);

    const hiddenList = await s.call('get', `${s.base}?is_active=false`);
    expect(hiddenList.body.data.map((p: any) => p.id)).toEqual([s.product.id]);
    expect(hiddenList.body.data[0].is_active).toBe(false);
    expect((await s.call('get', `${s.base}?is_active=true`)).body.data).toEqual(
      [],
    );
    expect((await s.call('get', `${s.base}/summary`)).body.data).toMatchObject({
      hidden: 1,
      by_status: { published: 1 },
    });
  });

  it('hidden products can’t be wishlisted, added to a cart or checked out', async () => {
    const s = await shop();
    const { CartService } = await import(
      'src/modules/storefront/cart/cart.service'
    );
    const { WishlistService } = await import(
      'src/modules/storefront/wishlist/wishlist.service'
    );
    const { OrderService } = await import(
      'src/modules/vendor/orders/order.service'
    );
    const buyer = await makeCustomer(t.sequelize);
    const cart = t.app.get(CartService);
    const item = {
      product_id: s.product.id,
      product_variant_id: s.variant.id,
      store_id: s.store.id,
      quantity: 1,
    } as any;
    await cart.addToCart(buyer.customer.id, item);
    await t.app.get(WishlistService).save(buyer.customer.id, s.product.id);

    await s.call('patch', `${s.base}/${s.product.id}`, { is_active: false });

    await expect(cart.addToCart(buyer.customer.id, item)).rejects.toThrow(
      /not available/,
    );
    await expect(
      t.app.get(WishlistService).save(buyer.customer.id, s.product.id),
    ).rejects.toThrow(/not found/);
    expect(
      await t.app.get(WishlistService).visibleIds(buyer.customer.id),
    ).toEqual([]);
    await expect(
      t.app
        .get(OrderService)
        .createCheckoutFromCart(
          buyer.customer.id,
          buyer.address.id,
          require('crypto').randomUUID(),
        ),
    ).rejects.toThrow(/no longer available/);

    // Shown again: the saved item and the cart work as before
    await s.call('patch', `${s.base}/${s.product.id}`, { is_active: true });
    expect(
      await t.app.get(WishlistService).visibleIds(buyer.customer.id),
    ).toEqual([s.product.id]);
  });

  it('existing orders, stock and variants are untouched, and the order can still be fulfilled', async () => {
    const {
      shop: s0,
      order,
      orders,
    } = await paidOrder(t, { price: 10000, quantity: 2 });
    const token = await login(t.app, s0.owner.email);
    const variantsBefore = await m().ProductVariantModel.count({
      where: { product_id: s0.product.id },
    });
    const invBefore = (
      await m().InventoryModel.findByPk(s0.inventory.id)
    ).toJSON();
    const itemsBefore = await m().OrderItemModel.count({
      where: { order_id: order.id },
    });
    const movementsBefore = await m().InventoryMovementModel?.count({
      where: { variant_id: s0.variant.id },
    });

    const res = await http()
      .patch(`/api/v1/vendors/${s0.vendor.id}/products/${s0.product.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ is_active: false });
    expect(res.status).toBe(200);

    const inv = (await m().InventoryModel.findByPk(s0.inventory.id)).toJSON();
    expect([inv.stock_quantity, inv.reserved_quantity]).toEqual([
      invBefore.stock_quantity,
      invBefore.reserved_quantity,
    ]);
    expect(
      await m().ProductVariantModel.count({
        where: { product_id: s0.product.id },
      }),
    ).toBe(variantsBefore);
    expect(
      await m().OrderItemModel.count({ where: { order_id: order.id } }),
    ).toBe(itemsBefore);
    if (m().InventoryMovementModel) {
      expect(
        await m().InventoryMovementModel.count({
          where: { variant_id: s0.variant.id },
        }),
      ).toBe(movementsBefore);
    }
    expect((await m().OrderModel.findByPk(order.id)).status).toBe(order.status);

    // The paid order still goes through to delivery
    const delivered = await deliver(orders, order.id);
    expect(delivered.status).toBe('delivered');
  });

  it('only the owning business, with product:update, can change it', async () => {
    const mine = await shop();
    const other = await shop();
    const theirs = await other.call(
      'patch',
      `/vendors/${other.vendor.id}/products/${mine.product.id}`,
      { is_active: false },
    );
    expect([403, 404]).toContain(theirs.status);
    const viaMyPath = await other.call(
      'patch',
      `${mine.base}/${mine.product.id}`,
      { is_active: false },
    );
    expect([403, 404]).toContain(viaMyPath.status);

    const viewer = await makeMember(t.sequelize, mine.vendor.id, [
      'product:view',
    ]);
    const viewerToken = await login(t.app, viewer.email);
    const denied = await http()
      .patch(`/api/v1${mine.base}/${mine.product.id}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ is_active: false });
    expect(denied.status).toBe(403);
    expect((await m().ProductModel.findByPk(mine.product.id)).is_active).toBe(
      true,
    );

    const editor = await makeMember(t.sequelize, mine.vendor.id, [
      'product:update',
    ]);
    const editorToken = await login(t.app, editor.email);
    const allowed = await http()
      .patch(`/api/v1${mine.base}/${mine.product.id}`)
      .set('Authorization', `Bearer ${editorToken}`)
      .send({ is_active: false });
    expect(allowed.status).toBe(200);
  });

  it('create defaults to shown, can start hidden, and only takes true or false', async () => {
    const s = await shop();
    const create = (extra: Record<string, unknown>, n: string) =>
      s.call('post', s.base, {
        name: `Lamp ${n}`,
        slug: `lamp-${s.vendor.id}-${n}`,
        store_id: s.store.id,
        base_price: 5000,
        product_type: 'physical',
        variants: [{ sku: `LAMP-${s.vendor.id}-${n}`, price: 5000 }],
        ...extra,
      });
    const plain = await create({}, 'a');
    expect(plain.status).toBe(201);
    expect(
      (await m().ProductModel.findByPk(plain.body.data.id)).is_active,
    ).toBe(true);
    const hidden = await create({ is_active: false }, 'b');
    expect(hidden.status).toBe(201);
    expect(
      (await m().ProductModel.findByPk(hidden.body.data.id)).is_active,
    ).toBe(false);

    expect((await create({ is_active: 'no' }, 'c')).status).toBe(400);
    expect(
      (
        await s.call('patch', `${s.base}/${s.product.id}`, {
          is_active: 'false',
        })
      ).status,
    ).toBe(400);
    expect((await m().ProductModel.findByPk(s.product.id)).is_active).toBe(
      true,
    );
  });
});
