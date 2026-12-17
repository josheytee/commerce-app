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
