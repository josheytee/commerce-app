import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';

describe('store, product, cart and tracking endpoints', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  describe('vendor stores', () => {
    it('updates and deletes its own store', async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const base = `/api/vendors/${shop.vendor.id}/stores/${shop.store.id}`;

      const patched = await http().patch(base).set('Authorization', `Bearer ${token}`).send({ name: 'Renamed' });
      expect(patched.status).toBe(200);
      expect(patched.body.data.name).toBe('Renamed');

      const removed = await http().delete(base).set('Authorization', `Bearer ${token}`);
      expect(removed.status).toBeLessThan(300);
      const gone = await http().get(base).set('Authorization', `Bearer ${token}`);
      expect(gone.status).toBe(404);
      // Its products leave the storefront.
      expect((await http().get(`/api/products/${shop.product.id}`)).status).toBe(404);
    });

    it('closing a vendor hides its catalogue but keeps the records', async () => {
      const shop = await makeProduct(t.sequelize);
      const buyer = await makeCustomer(t.sequelize);
      const cart = t.app.get(CartService);
      await cart.addToCart(buyer.customer.id, {
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
      } as any);
      const { OrderService } = await import('src/modules/vendor/orders/order.service');
      const { orders } = await t.app.get(OrderService).createCheckoutFromCart(
        buyer.customer.id, buyer.address.id, require('crypto').randomUUID(),
      );

      const stranger = await makeProduct(t.sequelize);
      const strangerToken = await login(t.app, stranger.owner.email);
      const denied = await http().delete(`/api/vendors/${shop.vendor.id}`).set('Authorization', `Bearer ${strangerToken}`);
      expect([403, 404]).toContain(denied.status);

      const token = await login(t.app, shop.owner.email);
      const res = await http().delete(`/api/vendors/${shop.vendor.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBeLessThan(300);

      expect((await http().get(`/api/products/${shop.product.id}`)).status).toBe(404);
      const m = t.sequelize.models as any;
      const kept = await m.VendorModel.findByPk(shop.vendor.id, { paranoid: false });
      expect(kept.deleted_at).toBeTruthy();
      expect(await m.VendorModel.findByPk(shop.vendor.id)).toBeNull();
      expect(await m.ProductModel.findByPk(shop.product.id)).toMatchObject({ is_active: false });
      expect(await m.OrderModel.findByPk(orders[0].id)).toMatchObject({ vendor_id: shop.vendor.id });
    });

    it("cannot touch another vendor's store", async () => {
      const mine = await makeProduct(t.sequelize);
      const theirs = await makeProduct(t.sequelize);
      const token = await login(t.app, mine.owner.email);
      const res = await http()
        .patch(`/api/vendors/${theirs.vendor.id}/stores/${theirs.store.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Hijacked' });
      // Hidden either way: forbidden by the vendor guard or not found.
      expect([403, 404]).toContain(res.status);
      await theirs.store.reload();
      expect(theirs.store.name).not.toBe('Hijacked');
    });
  });

  describe('public products', () => {
    it('lists and shows published products without vendor-only fields', async () => {
      const shop = await makeProduct(t.sequelize, { price: 2500 });
      await shop.variant.update({ cost_price: 1000 });

      const list = await http().get('/api/products');
      expect(list.status).toBe(200);
      const byId = await http().get(`/api/products/${shop.product.id}`);
      expect(byId.status).toBe(200);
      const bySlug = await http().get(`/api/products/slug/${shop.product.slug}`);
      expect(bySlug.status).toBe(200);

      for (const body of [list.body, byId.body, bySlug.body]) {
        const text = JSON.stringify(body);
        expect(text).not.toContain('cost_price');
        expect(text).not.toContain('password_hash');
      }
      const variant = byId.body.data.variants[0];
      expect(variant).toMatchObject({ price: 2500, available_quantity: 5, is_in_stock: true });
      expect(byId.body.data.formatted_price).toContain('₦');
    });

    it('hides drafts', async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.product.update({ status: 'draft' });
      expect((await http().get(`/api/products/${shop.product.id}`)).status).toBe(404);
      expect((await http().get(`/api/products/slug/${shop.product.slug}`)).status).toBe(404);
      const list = await http().get('/api/products');
      expect(JSON.stringify(list.body)).not.toContain(shop.product.slug);
    });
  });

  describe('public vendor profiles', () => {
    it('show only public fields: no accounts, password hashes, orders or KYC data', async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.vendor.update({ tax_id: 'TIN-SECRET-1', document_url: 'https://kyc.example/doc.pdf' });
      const buyer = await makeCustomer(t.sequelize);
      await t.app.get(CartService).addToCart(buyer.customer.id, {
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
      } as any);
      const { OrderService } = await import('src/modules/vendor/orders/order.service');
      await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, require('crypto').randomUUID());

      for (const res of [
        await http().get(`/api/v1/vendors/${shop.vendor.id}`),
        await http().get('/api/v1/vendors?limit=100'),
      ]) {
        expect(res.status).toBe(200);
        const body = JSON.stringify(res.body);
        expect(body).toContain(shop.vendor.slug);
        for (const secret of ['password_hash', shop.owner.email, 'Allen Avenue', 'TIN-SECRET-1', 'kyc.example', '"orders"', '"users"']) {
          expect([secret, body.includes(secret)]).toEqual([secret, false]);
        }
      }
    });

    it("vendor dashboard routes (drafts, cost prices) need the vendor's members", async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.variant.update({ cost_price: 4321 });
      const v = shop.vendor.id;
      const paths = [`/api/v1/vendors/${v}/stores`, `/api/v1/vendors/${v}/stores/${shop.store.id}`,
        `/api/v1/vendors/${v}/products`, `/api/v1/vendors/${v}/products/${shop.product.id}`];
      const stranger = await login(t.app, (await makeProduct(t.sequelize)).owner.email);
      const owner = await login(t.app, shop.owner.email);
      for (const path of paths) {
        expect([path, (await http().get(path)).status]).toEqual([path, 401]);
        expect([403, 404]).toContain((await http().get(path).set('Authorization', `Bearer ${stranger}`)).status);
        expect([path, (await http().get(path).set('Authorization', `Bearer ${owner}`)).status]).toEqual([path, 200]);
      }
    });

    it('hide vendors that are not selling', async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.vendor.update({ status: 'pending' });
      expect((await http().get(`/api/v1/vendors/${shop.vendor.id}`)).status).toBe(404);
      const list = await http().get('/api/v1/vendors?status=pending&limit=100');
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain(shop.vendor.slug);
    });
  });

  describe('product list queries', () => {
    const slugs = (res: any) => (res.body.data ?? res.body.items ?? []).map((p: any) => p.slug);

    it('filters and sorts by variant price, rating and deals', async () => {
      const cheap = await makeProduct(t.sequelize, { price: 1500 });
      const dear = await makeProduct(t.sequelize, { price: 90000 });
      // A rating only counts with reviews behind it (total_ratings), as product reviews keep them.
      await cheap.product.update({ average_rating: 4.5, total_ratings: 2, meta_keywords: 'zebra-striped' });
      await dear.variant.update({ compare_at_price: 120000 });
      await cheap.product.reload();
      expect(Number(cheap.product.min_variant_price)).toBe(1500);

      const range = await http().get('/api/products?minPrice=1000&maxPrice=2000&limit=100');
      expect(range.status).toBe(200);
      expect(slugs(range)).toContain(cheap.product.slug);
      expect(slugs(range)).not.toContain(dear.product.slug);

      for (const sortBy of ['base_price', 'rating', 'total_ratings', 'views', 'sales_count', 'name']) {
        for (const sortOrder of ['ASC', 'DESC']) {
          const res = await http().get(`/api/products?sortBy=${sortBy}&sortOrder=${sortOrder}&limit=100`);
          expect([sortBy, sortOrder, res.status]).toEqual([sortBy, sortOrder, 200]);
        }
      }
      const byPrice = slugs(await http().get('/api/products?sortBy=base_price&sortOrder=ASC&limit=100'));
      expect(byPrice.indexOf(cheap.product.slug)).toBeLessThan(byPrice.indexOf(dear.product.slug));

      const rated = await http().get('/api/products?minRating=4&limit=100');
      expect(slugs(rated)).toContain(cheap.product.slug);
      expect(slugs(rated)).not.toContain(dear.product.slug);

      const deals = await http().get('/api/products?filter=flash-deals&limit=100');
      expect(deals.status).toBe(200);
      expect(slugs(deals)).toContain(dear.product.slug);
      expect(slugs(deals)).not.toContain(cheap.product.slug);

      const found = await http().get('/api/products?search=zebra-striped');
      expect(slugs(found)).toEqual([cheap.product.slug]);

      for (const filter of ['best-sellers', 'most-popular', 'top-rated', 'new-arrivals', 'featured']) {
        expect([filter, (await http().get(`/api/products?filter=${filter}`)).status]).toEqual([filter, 200]);
      }
      expect((await http().get('/api/products?fields=id,slug,notAColumn')).status).toBe(200);
    });
  });

  describe('cart', () => {
    it("clearing my cart empties it and leaves other customers' carts alone", async () => {
      const cart = t.app.get(CartService);
      const item = await makeProduct(t.sequelize, { stock: 10 });
      const a = await makeCustomer(t.sequelize);
      const b = await makeCustomer(t.sequelize);
      const add = (c: any) =>
        cart.addToCart(c.customer.id, {
          product_id: item.product.id, product_variant_id: item.variant.id, store_id: item.store.id, quantity: 1,
        } as any);
      await add(b);
      await add(a);

      const token = await login(t.app, a.user.email);
      const res = await http().delete('/api/cart/clear').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);

      const m = t.sequelize.models as any;
      const cartA = await m.CartModel.findOne({ where: { customer_id: a.customer.id } });
      const cartB = await m.CartModel.findOne({ where: { customer_id: b.customer.id } });
      expect(await m.CartItemModel.count({ where: { cart_id: cartA.id } })).toBe(0);
      expect(await m.CartItemModel.count({ where: { cart_id: cartB.id } })).toBe(1);
      const inv = await m.InventoryModel.findByPk(item.inventory.id);
      expect(Number(inv.reserved_quantity)).toBe(1);
    });

    it('removing an item releases its hold', async () => {
      const cart = t.app.get(CartService);
      const item = await makeProduct(t.sequelize, { stock: 10 });
      const a = await makeCustomer(t.sequelize);
      const added: any = await cart.addToCart(a.customer.id, {
        product_id: item.product.id, product_variant_id: item.variant.id, store_id: item.store.id, quantity: 3,
      } as any);
      const token = await login(t.app, a.user.email);
      const res = await http()
        .delete(`/api/cart/items/${added.items[0].id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      const inv = await (t.sequelize.models as any).InventoryModel.findByPk(item.inventory.id);
      expect(Number(inv.reserved_quantity)).toBe(0);
    });
  });
});
