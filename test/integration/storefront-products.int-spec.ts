import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, makeProduct, makeService } from './fixtures';

/**
 * What a storefront needs to sell from a product list or page: stock by the
 * rule checkout enforces (stock minus reserved), the variant a card adds to
 * cart, an image, and a vendor reachable by slug.
 */
describe('storefront products', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const listed = async (vendorId: number, query: Record<string, any> = {}) => {
    const res = await http().get('/api/v1/products').query({ vendorId, limit: 50, ...query });
    expect(res.status).toBe(200);
    return res.body.data as any[];
  };

  it('lists stock, the card variant and an image without loading variants', async () => {
    const shop = await makeProduct(t.sequelize, { stock: 9 });
    await shop.inventory.update({ reserved_quantity: 4 });
    await m().MediaModel.create({
      url: 'https://cdn.example.test/thing.jpg',
      type: 'product_image',
      entity_type: 'product',
      entity_id: shop.product.id,
      is_primary: true,
    }, { validate: false });

    const [p] = await listed(shop.vendor.id);
    expect(p).toMatchObject({
      id: shop.product.id,
      in_stock: true,
      available_quantity: 5,
      default_variant_id: shop.variant.id,
      variant_count: 1,
      featured_image: 'https://cdn.example.test/thing.jpg',
    });
  });

  it('shows a fully reserved product as out of stock, in the list and on its page', async () => {
    const shop = await makeProduct(t.sequelize, { stock: 3 });
    await shop.inventory.update({ reserved_quantity: 3 });

    const [p] = await listed(shop.vendor.id);
    expect(p).toMatchObject({ in_stock: false, available_quantity: 0 });

    const page = await http().get(`/api/v1/products/slug/${shop.product.slug}`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ in_stock: false, available_quantity: 0, default_variant_id: shop.variant.id });

    expect(await listed(shop.vendor.id, { inStock: 'true' })).toHaveLength(0);
    expect(await listed(shop.vendor.id, { inStock: 'false' })).toHaveLength(1);
  });

  it('treats a service as available with no stock count', async () => {
    const shop = await makeService(t.sequelize);
    const [p] = await listed(shop.vendor.id);
    expect(p).toMatchObject({ product_type: 'service', in_stock: true, available_quantity: null });
  });

  it('serves a product page with variant images (variant_image media type)', async () => {
    const shop = await makeProduct(t.sequelize);
    await m().MediaModel.create({
      url: 'https://cdn.example.test/variant.jpg',
      type: 'variant_image',
      entity_type: 'product_variant',
      entity_id: shop.variant.id,
    }, { validate: false });

    const res = await http().get(`/api/v1/products/${shop.product.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.variants[0].id).toBe(shop.variant.id);
  });

  it("lists a vendor category's products (the storefront's category pages)", async () => {
    const category = await m().CategoryModel.create({ name: `Cat ${Date.now()}` }, { validate: false });
    const inside = await makeProduct(t.sequelize);
    const outside = await makeProduct(t.sequelize);
    await inside.vendor.update({ category_id: category.id }, { validate: false });

    const res = await http().get('/api/v1/products').query({ vendorCategoryId: category.id, limit: 50 });
    expect(res.status).toBe(200);
    const ids = res.body.data.map((p: any) => p.id);
    expect(ids).toContain(inside.product.id);
    expect(ids).not.toContain(outside.product.id);

    expect((await http().get('/api/v1/products').query({ vendorCategoryId: '1 OR 1=1' })).status).toBe(400);
  });

  it("shows a cart line's image but never the vendor's cost price", async () => {
    const shop = await makeProduct(t.sequelize, { stock: 4 });
    await shop.variant.update({ cost_price: 6000 }, { validate: false });
    await m().MediaModel.create({
      url: 'https://cdn.example.test/cart.jpg',
      type: 'product_image',
      entity_type: 'product',
      entity_id: shop.product.id,
    }, { validate: false });
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);

    const add = await http().post('/api/v1/cart').set('Authorization', `Bearer ${token}`).send({
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
    });
    expect(add.status).toBe(201);

    const cart = await http().get('/api/v1/cart').set('Authorization', `Bearer ${token}`);
    expect(cart.status).toBe(200);
    const [line] = cart.body.data.items;
    expect(line.variant.cost_price).toBeUndefined();
    expect(line.variant.product.image_url).toBe('https://cdn.example.test/cart.jpg');
    expect(JSON.stringify(cart.body)).not.toContain('6000');
  });

  it('reuses an emptied cart, so checkout sees what the shopper added next', async () => {
    const shop = await makeProduct(t.sequelize, { stock: 5 });
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);
    const as = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const add = () => as(http().post('/api/v1/cart')).send({
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
    });

    expect((await add()).status).toBe(201);
    expect((await as(http().delete('/api/v1/cart/clear'))).status).toBe(200);
    const emptied = await as(http().get('/api/v1/cart'));
    expect(emptied.body.data.items).toEqual([]);

    expect((await add()).status).toBe(201);
    const carts = await m().CartModel.findAll({ where: { customer_id: buyer.customer.id, status: 'active' } });
    expect(carts).toHaveLength(1);

    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    expect(orders).toHaveLength(1);
  });

  it('finds a selling vendor by slug, and hides one that is not selling', async () => {
    const shop = await makeProduct(t.sequelize);
    const res = await http().get(`/api/v1/vendors/slug/${shop.vendor.slug}`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(shop.vendor.id);
    expect(res.body.data.user_id).toBeUndefined();

    await shop.vendor.update({ status: 'suspended' }, { validate: false });
    expect((await http().get(`/api/v1/vendors/slug/${shop.vendor.slug}`)).status).toBe(404);
  });

  it("shows each store's city, state and sections with what they sell, never the street address", async () => {
    const shop = await makeProduct(t.sequelize);
    const { address } = await makeCustomer(t.sequelize);
    const storeAddress = await m().AddressModel.create({
      addressable_id: shop.store.id,
      addressable_type: 'store',
      address_type: 'physical',
      contact_name: 'Front desk',
      contact_phone: '+2348000000009',
      address_line1: '12 Secret Close',
      city_id: address.city_id,
      state_id: address.state_id,
      country_id: address.country_id,
    }, { validate: false });
    await shop.store.update({ address_id: storeAddress.id }, { validate: false });

    const section = (name: string, sort_order: number, is_active = true) =>
      m().SectionModel.create(
        { name, slug: `${name.toLowerCase()}-${shop.store.id}`, store_id: shop.store.id, sort_order, is_active },
        { validate: false },
      );
    const shoes = await section('Shoes', 2);
    const bags = await section('Bags', 1);
    await section('Hidden', 0, false);
    await shop.product.update({ section_id: shoes.id });
    // A draft and a deleted product don't count
    for (const status of ['draft', 'published']) {
      const extra = await m().ProductModel.create({
        name: `Extra ${status}`, slug: `extra-${status}-${shop.store.id}`, store_id: shop.store.id,
        vendor_id: shop.vendor.id, section_id: shoes.id, status, product_type: 'simple', is_active: true,
      }, { validate: false });
      if (status === 'published') await extra.destroy();
    }

    // Another vendor's product filed under this section isn't this store's
    const other = await makeProduct(t.sequelize);
    await other.product.update({ section_id: shoes.id });

    const res = await http().get(`/api/v1/vendors/${shop.vendor.id}`);
    expect(res.status).toBe(200);
    const [store] = res.body.data.stores;
    expect(store.address).toEqual({ id: storeAddress.id, city: { id: address.city_id, name: 'Ikeja' }, state: { id: address.state_id, name: 'Lagos' } });
    expect(JSON.stringify(res.body.data)).not.toContain('Secret Close');
    expect(JSON.stringify(res.body.data)).not.toContain('+2348000000009');
    expect(store.sections.map((s: any) => [s.name, s.product_count])).toEqual([['Bags', 0], ['Shoes', 1]]);
    expect(bags.id).toBe(store.sections[0].id);

    // The counts match what the product list returns for the section
    expect(await listed(shop.vendor.id, { categoryId: shoes.id })).toHaveLength(1);
  });

  it("lets a business's members read its own profile while it awaits approval", async () => {
    const shop = await makeProduct(t.sequelize);
    await shop.vendor.update({ status: 'pending', business_email: 'hello@shop.example.test' }, { validate: false });
    const own = `/api/v1/vendors/${shop.vendor.id}/profile`;

    // The public profile hides a business that isn't selling
    expect((await http().get(`/api/v1/vendors/${shop.vendor.id}`)).status).toBe(404);

    // Its owner sees it, with the contact details the settings form edits
    const owner = await http().get(own).set('Authorization', `Bearer ${await login(t.app, shop.owner.email)}`);
    expect(owner.status).toBe(200);
    expect(owner.body.data).toMatchObject({
      id: shop.vendor.id,
      status: 'pending',
      business_phone: '+2348000000001',
      business_email: 'hello@shop.example.test',
    });
    expect(owner.body.data.user_id).toBeUndefined();

    // So does staff with no particular permission (reads need none)
    const staff = await makeMember(t.sequelize, shop.vendor.id, []);
    expect((await http().get(own).set('Authorization', `Bearer ${await login(t.app, staff.email)}`)).status).toBe(200);

    // Anyone else gets 404, and signed-out callers 401
    const stranger = await makeCustomer(t.sequelize);
    expect((await http().get(own).set('Authorization', `Bearer ${await login(t.app, stranger.user.email)}`)).status).toBe(404);
    expect((await http().get(own)).status).toBe(401);
  });
});
