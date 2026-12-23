/**
 * Vendor inventory management V1: summary, list and filters, adjustments,
 * thresholds, the movement history, and that every step of the order
 * lifecycle shows up in that history with the right figures.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, makeProduct, makeService } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';
import { InventoryReservationService } from 'src/modules/vendor/inventory/inventory-reservation.service';

describe('inventory management', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;
  const http = () => request(t.app.getHttpServer());

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  type Shop = Awaited<ReturnType<typeof makeProduct>> & { token: string };

  async function shop(opts: { stock?: number; price?: number } = {}): Promise<Shop> {
    const s = await makeProduct(t.sequelize, { stock: opts.stock ?? 10, price: opts.price ?? 5000 });
    return { ...s, token: await login(t.app, s.owner.email) };
  }

  const get = (s: { token: string }, vendorId: number, path: string) =>
    http().get(`/api/v1/vendors/${vendorId}/inventory${path}`).set('Authorization', `Bearer ${s.token}`);
  const post = (s: { token: string }, vendorId: number, path: string, body: any) =>
    http().post(`/api/v1/vendors/${vendorId}/inventory${path}`).set('Authorization', `Bearer ${s.token}`).send(body);
  const patch = (s: { token: string }, vendorId: number, path: string, body: any) =>
    http().patch(`/api/v1/vendors/${vendorId}/inventory${path}`).set('Authorization', `Bearer ${s.token}`).send(body);

  const adjust = (s: Shop, body: any, variantId = s.variant.id) =>
    post(s, s.vendor.id, `/variants/${variantId}/adjustments`, body);

  /** A second variant (and its stock row) on the shop's product. */
  async function addVariant(s: Shop, stock: number, extra: Record<string, any> = {}) {
    const variant = await m().ProductVariantModel.create(
      { product_id: s.product.id, vendor_id: s.vendor.id, store_id: s.store.id, sku: `SKU-${randomUUID().slice(0, 8)}`, price: 5000, weight: 1, ...extra },
      { validate: false },
    );
    const inventory = await m().InventoryModel.create({ variant_id: variant.id, stock_quantity: stock, reserved_quantity: 0 });
    return { variant, inventory };
  }

  async function addToCart(s: { product: any; variant: any; store: any }, quantity: number) {
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: s.product.id, product_variant_id: s.variant.id, store_id: s.store.id, quantity,
    } as any);
    return buyer;
  }

  async function checkout(buyer: any) {
    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    return orders[0];
  }

  const stockOf = async (inventoryId: number) => {
    const row = await m().InventoryModel.findByPk(inventoryId);
    return { stock: row.stock_quantity, reserved: row.reserved_quantity };
  };

  const movementsOf = (variantId: number) =>
    m().InventoryMovementModel.findAll({ where: { variant_id: variantId }, order: [['id', 'ASC']] });

  /** History must explain the current figures exactly. */
  async function expectHistoryAddsUp(inventoryId: number, variantId: number, opening = { stock: 0, reserved: 0 }) {
    const rows = await movementsOf(variantId);
    let stock = opening.stock;
    let reserved = opening.reserved;
    for (const r of rows) {
      expect(r.stock_before).toBe(stock);
      expect(r.reserved_before).toBe(reserved);
      stock = r.stock_after;
      reserved = r.reserved_after;
    }
    expect(await stockOf(inventoryId)).toEqual({ stock, reserved });
  }

  // ------------------------------------------------------------------ summary

  describe('summary', () => {
    it('counts products, variants and units from the whole vendor, physical only', async () => {
      const s = await shop({ stock: 10 });
      await addVariant(s, 0); // out of stock
      const low = await addVariant(s, 3);
      await low.inventory.update({ low_stock_threshold: 5 });
      await s.inventory.update({ low_stock_threshold: null });
      // A download and a service on the same vendor are not physical stock
      const dl = await m().ProductModel.create(
        { name: 'Ebook', slug: `ebook-${randomUUID()}`, store_id: s.store.id, vendor_id: s.vendor.id, status: 'published', product_type: 'digital' },
        { validate: false },
      );
      const dlv = await m().ProductVariantModel.create({ product_id: dl.id, vendor_id: s.vendor.id, store_id: s.store.id, sku: `DL-${dl.id}`, price: 100 }, { validate: false });
      await m().InventoryModel.create({ variant_id: dlv.id, stock_quantity: 999, reserved_quantity: 0 });
      // Reserve 2 of the first variant through a real cart
      await addToCart(s, 2);

      const res = await get(s, s.vendor.id, '/summary');
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        products: 1,
        variants: 3,
        stock_on_hand: 13,
        reserved: 2,
        available: 11,
        low_stock: 1,
        out_of_stock: 1,
        no_threshold: 1,
      });
    });

    it('follows the store filter and refuses another vendor\'s store', async () => {
      const s = await shop({ stock: 4 });
      const other = await shop();
      const store2 = await m().StoreModel.create({ vendor_id: s.vendor.id, name: 'Branch', slug: `branch-${randomUUID()}`, status: 'active' }, { validate: false });
      const p2 = await m().ProductModel.create({ name: 'Branch thing', slug: `bt-${randomUUID()}`, store_id: store2.id, vendor_id: s.vendor.id, status: 'published', product_type: 'simple' }, { validate: false });
      const v2 = await m().ProductVariantModel.create({ product_id: p2.id, vendor_id: s.vendor.id, store_id: store2.id, sku: `B-${p2.id}`, price: 10 }, { validate: false });
      await m().InventoryModel.create({ variant_id: v2.id, stock_quantity: 7, reserved_quantity: 0 });

      expect((await get(s, s.vendor.id, `/summary?store_id=${store2.id}`)).body.data).toMatchObject({ products: 1, stock_on_hand: 7 });
      expect((await get(s, s.vendor.id, '/summary')).body.data).toMatchObject({ products: 2, stock_on_hand: 11 });
      expect((await get(s, s.vendor.id, `/summary?store_id=${other.store.id}`)).status).toBe(404);
    });
  });

  // ------------------------------------------------------------------ list

  describe('list', () => {
    it('lists one row per variant with real figures, and combines filters', async () => {
      const s = await shop({ stock: 20 });
      await s.product.update({ name: 'Blue Kettle' });
      await s.variant.update({ variant_name: 'Large' });
      const small = await addVariant(s, 2, { variant_name: 'Small' });
      await small.inventory.update({ low_stock_threshold: 5 });
      await addToCart(s, 3);

      const all = await get(s, s.vendor.id, '');
      expect(all.status).toBe(200);
      expect(all.body.meta.pagination).toMatchObject({ totalItems: 2, currentPage: 1 });
      const large = all.body.data.find((r: any) => r.variant_id === s.variant.id);
      expect(large).toMatchObject({
        product_id: s.product.id,
        product_name: 'Blue Kettle',
        product_type: 'physical',
        variant_name: 'Large',
        variant_count: 2,
        store: { id: s.store.id, name: s.store.name },
        stock_on_hand: 20,
        reserved: 3,
        available: 17,
        stock_status: 'in_stock',
      });

      const lowOnly = await get(s, s.vendor.id, '?stock_status=low_stock');
      expect(lowOnly.body.data.map((r: any) => r.variant_id)).toEqual([small.variant.id]);
      const reserved = await get(s, s.vendor.id, '?stock_status=reserved');
      expect(reserved.body.data.map((r: any) => r.variant_id)).toEqual([s.variant.id]);
      // Combined: search by name AND a stock range that only Small meets
      const combined = await get(s, s.vendor.id, `?search=kettle&min_stock=1&max_stock=5`);
      expect(combined.body.data.map((r: any) => r.variant_id)).toEqual([small.variant.id]);
      // Search by SKU and by exact product id
      expect((await get(s, s.vendor.id, `?search=${encodeURIComponent(s.variant.sku)}`)).body.meta.pagination.totalItems).toBe(1);
      expect((await get(s, s.vendor.id, `?search=${s.product.id}`)).body.meta.pagination.totalItems).toBe(2);
      // Search treats % and _ literally
      expect((await get(s, s.vendor.id, `?search=${encodeURIComponent('%')}`)).body.meta.pagination.totalItems).toBe(0);
    });

    it('paginates and sorts on the server', async () => {
      const s = await shop({ stock: 1 });
      for (const n of [5, 9, 3]) await addVariant(s, n);
      const page1 = await get(s, s.vendor.id, '?sort=stock_on_hand&order=desc&limit=2&page=1');
      const page2 = await get(s, s.vendor.id, '?sort=stock_on_hand&order=desc&limit=2&page=2');
      expect(page1.body.data.map((r: any) => r.stock_on_hand)).toEqual([9, 5]);
      expect(page2.body.data.map((r: any) => r.stock_on_hand)).toEqual([3, 1]);
      expect(page1.body.meta.pagination).toMatchObject({ totalItems: 4, totalPages: 2, itemsPerPage: 2 });
      expect((await get(s, s.vendor.id, '?limit=101')).status).toBe(400);
      expect((await get(s, s.vendor.id, '?sort=cost_price')).status).toBe(400);
    });

    it('treats no_threshold=false as no filter, and filters by section and update date', async () => {
      const s = await shop();
      const section = await m().SectionModel.create({ store_id: s.store.id, name: 'Kitchen', slug: `k-${randomUUID()}` }, { validate: false });
      await s.product.update({ section_id: section.id });
      await s.inventory.update({ low_stock_threshold: null });
      const other = await addVariant(s, 4);

      expect((await get(s, s.vendor.id, '?no_threshold=false')).body.meta.pagination.totalItems).toBe(2);
      expect((await get(s, s.vendor.id, '?no_threshold=true')).body.data.map((r: any) => r.variant_id)).toEqual([s.variant.id]);
      const bySection = await get(s, s.vendor.id, `?section_id=${section.id}`);
      expect(bySection.body.meta.pagination.totalItems).toBe(2);
      expect(bySection.body.data[0].section).toEqual({ id: section.id, name: 'Kitchen' });
      expect(other).toBeTruthy();
      expect((await get(s, s.vendor.id, '?updated_from=2000-01-01&updated_to=2000-01-02')).body.meta.pagination.totalItems).toBe(0);
      expect((await get(s, s.vendor.id, '?updated_from=2000-01-01')).body.meta.pagination.totalItems).toBe(2);
      expect((await get(s, s.vendor.id, '?updated_from=yesterday')).status).toBe(400);
    });

    it('excludes services; lists downloads only when asked, as unlimited', async () => {
      const svc = await makeService(t.sequelize);
      const token = await login(t.app, svc.owner.email);
      const res = await get({ token }, svc.vendor.id, '');
      expect(res.status).toBe(200);
      expect(res.body.meta.pagination.totalItems).toBe(0);
      expect((await get({ token }, svc.vendor.id, '/summary')).body.data.variants).toBe(0);

      const s = await shop();
      await s.product.update({ product_type: 'digital' });
      expect((await get(s, s.vendor.id, '')).body.meta.pagination.totalItems).toBe(0);
      const digital = await get(s, s.vendor.id, '?product_type=digital');
      expect(digital.body.data[0]).toMatchObject({ product_type: 'digital', stock_on_hand: null, available: null, stock_status: 'not_tracked' });
    });
  });

  // ------------------------------------------------------------------ isolation

  describe('vendor isolation', () => {
    it('never shows or changes another vendor\'s stock or history', async () => {
      const a = await shop({ stock: 10 });
      const b = await shop({ stock: 10 });
      await adjust(b, { type: 'increase', quantity: 1, reason: 'new_stock' });

      // A's token on B's vendor: 404, whatever the route
      expect((await get(a, b.vendor.id, '')).status).toBe(404);
      expect((await get(a, b.vendor.id, '/summary')).status).toBe(404);
      expect((await get(a, b.vendor.id, '/movements')).status).toBe(404);
      // B's variant through A's own vendor: not found, and nothing changes
      expect((await get(a, a.vendor.id, `/variants/${b.variant.id}`)).status).toBe(404);
      expect((await adjust(a, { type: 'decrease', quantity: 5, reason: 'lost' }, b.variant.id)).status).toBe(404);
      expect((await patch(a, a.vendor.id, `/variants/${b.variant.id}/threshold`, { low_stock_threshold: 1 })).status).toBe(404);
      expect(await stockOf(b.inventory.id)).toEqual({ stock: 11, reserved: 0 });
      // A's history doesn't include B's movement, even filtered by B's variant
      const hist = await get(a, a.vendor.id, `/movements?variant_id=${b.variant.id}`);
      expect(hist.status).toBe(200);
      expect(hist.body.data).toEqual([]);
      // A returned-goods adjustment can't cite another vendor's order
      const buyer = await addToCart(b, 1);
      const order = await checkout(buyer);
      const res = await adjust(a, { type: 'increase', quantity: 1, reason: 'returned', order_id: order.id });
      expect(res.status).toBe(400);
    });

    it('members can read with product:view and need product:update to adjust', async () => {
      const s = await shop();
      const viewer = await makeMember(t.sequelize, s.vendor.id, ['product:view']);
      const editor = await makeMember(t.sequelize, s.vendor.id, ['product:view', 'product:update']);
      const nobody = await makeMember(t.sequelize, s.vendor.id, []);
      const v = { token: await login(t.app, viewer.email) };
      const e = { token: await login(t.app, editor.email) };
      const n = { token: await login(t.app, nobody.email) };

      expect((await get(v, s.vendor.id, '')).status).toBe(200);
      expect((await get(n, s.vendor.id, '')).status).toBe(403);
      expect((await post(v, s.vendor.id, `/variants/${s.variant.id}/adjustments`, { type: 'increase', quantity: 1, reason: 'new_stock' })).status).toBe(403);
      const ok = await post(e, s.vendor.id, `/variants/${s.variant.id}/adjustments`, { type: 'increase', quantity: 1, reason: 'new_stock' });
      expect(ok.status).toBe(200);
      expect(ok.body.data.movement.actor).toMatchObject({ type: 'vendor_user', id: editor.id });
    });
  });

  // ------------------------------------------------------------------ adjustments

  describe('adjustments', () => {
    it('increases, decreases and sets stock, each recorded with the actor', async () => {
      const s = await shop({ stock: 10 });
      const inc = await adjust(s, { type: 'increase', quantity: 5, reason: 'new_stock', note: 'Delivery #12' });
      expect(inc.status).toBe(200);
      expect(inc.body.data.item).toMatchObject({ stock_on_hand: 15, available: 15 });
      expect(inc.body.data.movement).toMatchObject({
        movement_type: 'manual_addition', stock_before: 10, stock_change: 5, stock_after: 15,
        reason: 'new_stock', note: 'Delivery #12', actor: { type: 'vendor_user', id: s.owner.id },
      });

      const dec = await adjust(s, { type: 'decrease', quantity: 2, reason: 'damaged' });
      expect(dec.body.data.movement).toMatchObject({ movement_type: 'manual_deduction', stock_change: -2, stock_after: 13 });

      const set = await adjust(s, { type: 'set', quantity: 8, reason: 'correction', expected_stock_on_hand: 13 });
      expect(set.body.data.movement).toMatchObject({ movement_type: 'stock_correction', stock_before: 13, stock_after: 8 });
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 8, reserved: 0 });
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 10, reserved: 0 });
    });

    it('validates reason against direction, notes, and quantities', async () => {
      const s = await shop({ stock: 10 });
      const bad = [
        { type: 'increase', quantity: 1, reason: 'damaged' },
        { type: 'decrease', quantity: 1, reason: 'new_stock' },
        { type: 'set', quantity: 3, reason: 'lost' },
        { type: 'increase', quantity: 0, reason: 'new_stock' },
        { type: 'increase', quantity: -1, reason: 'new_stock' },
        { type: 'increase', quantity: 1.5, reason: 'new_stock' },
        { type: 'increase', quantity: 1, reason: 'other' },
        { type: 'increase', quantity: 1, reason: 'other', note: '   ' },
        { type: 'increase', quantity: 1, reason: 'new_stock', order_id: 1 },
        { type: 'set', quantity: 10, reason: 'correction' },
        { type: 'decrease', quantity: 11, reason: 'lost' },
        { type: 'grow', quantity: 1, reason: 'new_stock' },
      ];
      for (const body of bad) {
        const res = await adjust(s, body);
        expect({ body, status: res.status }).toEqual({ body, status: 400 });
      }
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      expect(await movementsOf(s.variant.id)).toHaveLength(0);
      expect((await adjust(s, { type: 'increase', quantity: 1, reason: 'other', note: 'Found one' })).status).toBe(200);
    });

    it('never takes stock on hand below what is reserved', async () => {
      const s = await shop({ stock: 5 });
      await addToCart(s, 3);
      const res = await adjust(s, { type: 'decrease', quantity: 3, reason: 'lost' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/3 unit\(s\) are reserved/);
      expect((await adjust(s, { type: 'set', quantity: 2, reason: 'correction' })).status).toBe(400);
      const ok = await adjust(s, { type: 'set', quantity: 3, reason: 'correction' });
      expect(ok.status).toBe(200);
      expect(ok.body.data.item).toMatchObject({ stock_on_hand: 3, reserved: 3, available: 0, stock_status: 'out_of_stock' });
    });

    it('refuses an adjustment based on a stale figure (409)', async () => {
      const s = await shop({ stock: 10 });
      await addToCart(s, 1);
      await adjust(s, { type: 'decrease', quantity: 1, reason: 'lost' });
      const res = await adjust(s, { type: 'set', quantity: 4, reason: 'correction', expected_stock_on_hand: 10 });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/now 9/);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 9, reserved: 1 });
    });

    it('concurrent adjustments do not lose updates', async () => {
      const s = await shop({ stock: 100 });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          adjust(s, i % 2 ? { type: 'increase', quantity: 3, reason: 'new_stock' } : { type: 'decrease', quantity: 2, reason: 'damaged' }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
      // 5 × +3 and 5 × −2
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 105, reserved: 0 });
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 100, reserved: 0 });
    });

    it('concurrent adjustments with the same expected figure: one wins, the rest get 409', async () => {
      const s = await shop({ stock: 10 });
      const results = await Promise.all(
        Array.from({ length: 4 }, () => adjust(s, { type: 'decrease', quantity: 1, reason: 'lost', expected_stock_on_hand: 10 })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 9, reserved: 0 });
    });

    it('a sale racing a decrease cannot oversell or go below reserved', async () => {
      const s = await shop({ stock: 3 });
      const buyer = await addToCart(s, 2);
      const [, dec] = await Promise.all([
        checkout(buyer).then(() => t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id)),
        adjust(s, { type: 'decrease', quantity: 1, reason: 'lost' }),
      ]);
      expect(dec.status).toBe(200);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 0, reserved: 0 });
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 3, reserved: 0 });
    });

    it('a returned item can be restocked against its order', async () => {
      const s = await shop({ stock: 5 });
      const buyer = await addToCart(s, 2);
      const order = await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 3, reserved: 0 });

      expect((await adjust(s, { type: 'increase', quantity: 1, reason: 'returned', order_id: 999999 })).status).toBe(400);
      const res = await adjust(s, { type: 'increase', quantity: 1, reason: 'returned', order_id: order.id, note: 'Unopened' });
      expect(res.status).toBe(200);
      expect(res.body.data.movement).toMatchObject({
        movement_type: 'customer_return', stock_change: 1, order_id: order.id, order_reference: order.order_reference,
      });
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 4, reserved: 0 });
    });

    it('downloads have nothing to adjust', async () => {
      const s = await shop();
      await s.product.update({ product_type: 'digital' });
      expect((await adjust(s, { type: 'increase', quantity: 1, reason: 'new_stock' })).status).toBe(400);
      expect((await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: 2 })).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ thresholds + alerts

  describe('low-stock thresholds', () => {
    it('sets and clears the threshold; status follows it', async () => {
      const s = await shop({ stock: 4 });
      const set = await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: 4 });
      expect(set.status).toBe(200);
      expect(set.body.data).toMatchObject({ low_stock_threshold: 4, stock_status: 'low_stock' });
      const cleared = await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: null });
      expect(cleared.body.data).toMatchObject({ low_stock_threshold: null, stock_status: 'in_stock' });
      expect((await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: -1 })).status).toBe(400);
      expect((await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: 'x' })).status).toBe(400);
      // Thresholds are not stock: no movement
      expect(await movementsOf(s.variant.id)).toHaveLength(0);
    });

    it('emails the vendor once per dip, not on every change or cart hold', async () => {
      const s = await shop({ stock: 10 });
      await s.vendor.update({ business_email: `alerts-${s.vendor.id}@example.test` });
      await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: 3 });
      const alerts = () => m().NotificationModel.count({ where: { template: 'vendor.low_stock', recipient: `alerts-${s.vendor.id}@example.test` } });

      await adjust(s, { type: 'decrease', quantity: 6, reason: 'damaged' }); // 4 left: above 3
      expect(await alerts()).toBe(0);
      await adjust(s, { type: 'decrease', quantity: 2, reason: 'damaged' }); // 2 left: low
      expect(await alerts()).toBe(1);
      await adjust(s, { type: 'decrease', quantity: 1, reason: 'damaged' }); // still low: no repeat
      const buyer = await addToCart(s, 1); // holds don't re-alert either
      await t.app.get(CartService).clearCart(buyer.customer.id);
      expect(await alerts()).toBe(1);
      const inv = await m().InventoryModel.findByPk(s.inventory.id);
      expect(inv.low_stock_notified_at).not.toBeNull();

      await adjust(s, { type: 'increase', quantity: 10, reason: 'new_stock' }); // recovered: flag cleared
      expect((await inv.reload()).low_stock_notified_at).toBeNull();
    });
  });

  describe('low-stock emails', () => {
    it('none when a product is created with little stock; a second dip the same day emails again', async () => {
      const s = await shop({ stock: 10 });
      const email = `alerts2-${s.vendor.id}@example.test`;
      await s.vendor.update({ business_email: email });
      const alerts = () => m().NotificationModel.count({ where: { template: 'vendor.low_stock', recipient: email } });
      const sku = `LOW-${randomUUID().slice(0, 6)}`;
      const created = await http()
        .post(`/api/v1/vendors/${s.vendor.id}/products`)
        .set('Authorization', `Bearer ${s.token}`)
        .send({ name: `Low ${sku}`, slug: sku.toLowerCase(), status: 'draft', store_id: s.store.id, base_price: 100,
          variants: [{ variant_name: 'One', sku, price: 100, inventory: { stock_quantity: 2 } }] });
      expect(created.status).toBe(201);
      expect(await alerts()).toBe(0);

      await patch(s, s.vendor.id, `/variants/${s.variant.id}/threshold`, { low_stock_threshold: 3 });
      await adjust(s, { type: 'decrease', quantity: 8, reason: 'damaged' }); // dip 1
      await adjust(s, { type: 'increase', quantity: 8, reason: 'new_stock' }); // recovered
      await adjust(s, { type: 'decrease', quantity: 8, reason: 'damaged' }); // dip 2, same day
      expect(await alerts()).toBe(2);
      const [n] = await m().NotificationModel.findAll({ where: { template: 'vendor.low_stock', recipient: email }, limit: 1 });
      expect(n.data.url ?? '').not.toMatch(/stock_status=/);
    });
  });

  // ------------------------------------------------------------------ lifecycle in history

  describe('order lifecycle in the movement history', () => {
    it('cart hold, sale on payment: reserved then sold, adds up', async () => {
      const s = await shop({ stock: 10 });
      const buyer = await addToCart(s, 3);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 3 });
      const order = await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 7, reserved: 0 });

      const rows = await movementsOf(s.variant.id);
      expect(rows.map((r: any) => [r.movement_type, r.stock_change, r.reserved_change, r.actor_type])).toEqual([
        ['order_reservation', 0, 3, 'customer'],
        ['sale', -3, -3, 'system'],
      ]);
      expect(rows[0].actor_id).toBe(buyer.customer.id);
      expect(rows[1].order_id).toBe(order.id);
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 10, reserved: 0 });

      const api = await get(s, s.vendor.id, `/movements?variant_id=${s.variant.id}&movement_type=sale`);
      expect(api.body.data).toHaveLength(1);
      expect(api.body.data[0]).toMatchObject({ order_reference: order.order_reference, actor: { type: 'system', name: null } });
    });

    it('failed payment releases the hold', async () => {
      const s = await shop({ stock: 10 });
      const buyer = await addToCart(s, 2);
      await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('failed').id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      const last = (await movementsOf(s.variant.id)).pop();
      expect(last).toMatchObject({ movement_type: 'reservation_release', reason: 'payment_failed', reserved_change: -2 });
    });

    it('an expired checkout releases the hold', async () => {
      const s = await shop({ stock: 10 });
      const buyer = await addToCart(s, 2);
      const order = await checkout(buyer);
      await m().CheckoutSessionModel.update({ expires_at: new Date(Date.now() - 3_600_000) }, { where: { id: order.checkout_session_id } });
      await t.app.get(OrderService).expireCheckout(order.checkout_session_id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      expect((await movementsOf(s.variant.id)).pop()).toMatchObject({ movement_type: 'reservation_release', reason: 'checkout_expired' });
    });

    it('an expired cart hold is released by the sweep', async () => {
      const s = await shop({ stock: 10 });
      await addToCart(s, 4);
      await m().InventoryReservationModel.update({ expires_at: new Date(Date.now() - 60_000) }, { where: { variant_id: s.variant.id } });
      await t.app.get(InventoryReservationService).expireStaleReservations();
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      expect((await movementsOf(s.variant.id)).pop()).toMatchObject({ movement_type: 'reservation_release', reason: 'hold_expired', actor_type: 'system' });
    });

    it('cancelling a paid order puts the units back (sale reversal)', async () => {
      const s = await shop({ stock: 10 });
      const buyer = await addToCart(s, 2);
      const order = await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      await t.app.get(OrderService).cancelOrder(order.id, 'Out of time', 'vendor', s.vendor.id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      expect((await movementsOf(s.variant.id)).pop()).toMatchObject({
        movement_type: 'sale_reversal', stock_change: 2, order_id: order.id, actor_type: 'vendor_user', actor_id: null,
      });
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 10, reserved: 0 });
    });

    it('concurrent checkouts never oversell', async () => {
      const s = await shop({ stock: 3 });
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => addToCart(s, 1)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 3, reserved: 3 });
      await expectHistoryAddsUp(s.inventory.id, s.variant.id, { stock: 3, reserved: 0 });
    });

    it('product create, edit and delete are recorded', async () => {
      const s = await shop();
      const sku = `MUG-${randomUUID().slice(0, 6)}`;
      const created = await http()
        .post(`/api/v1/vendors/${s.vendor.id}/products`)
        .set('Authorization', `Bearer ${s.token}`)
        .send({
          name: `Mug ${sku}`, slug: sku.toLowerCase(), status: 'draft', store_id: s.store.id, base_price: 1000,
          variants: [{ variant_name: 'White', sku, price: 1000, inventory: { stock_quantity: 6 } }],
        });
      expect(created.status).toBe(201);
      const productId = created.body.data.id;
      const variant = await m().ProductVariantModel.findOne({ where: { product_id: productId } });
      expect(await movementsOf(variant.id)).toEqual([
        expect.objectContaining({ movement_type: 'initial_stock', stock_after: 6, actor_type: 'vendor_user', actor_id: s.owner.id }),
      ]);

      const edited = await http()
        .patch(`/api/v1/vendors/${s.vendor.id}/products/${productId}`)
        .set('Authorization', `Bearer ${s.token}`)
        .send({ variants: [{ id: variant.id, variant_name: 'White', sku, price: 1000, inventory: { stock_quantity: 9 } }] });
      expect(edited.status).toBe(200);
      expect((await movementsOf(variant.id)).pop()).toMatchObject({ movement_type: 'stock_correction', reason: 'product_edit', stock_before: 6, stock_after: 9 });

      const del = await http().delete(`/api/v1/vendors/${s.vendor.id}/products/${productId}`).set('Authorization', `Bearer ${s.token}`);
      expect(del.status).toBe(200);
      expect((await movementsOf(variant.id)).pop()).toMatchObject({ movement_type: 'stock_correction', reason: 'variant_removed', stock_after: 0 });
    });

    it('a product edit with a stale stock figure is refused, not saved over a sale', async () => {
      const s = await shop({ stock: 10 });
      const edit = (inventory: any) =>
        http()
          .patch(`/api/v1/vendors/${s.vendor.id}/products/${s.product.id}`)
          .set('Authorization', `Bearer ${s.token}`)
          .send({ variants: [{ id: s.variant.id, variant_name: 'Default', sku: s.variant.sku, price: 5000, inventory }] });
      // The form was opened at 10; a unit sells meanwhile
      const buyer = await addToCart(s, 1);
      await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 9, reserved: 0 });

      const stale = await edit({ stock_quantity: 10, expected_stock_quantity: 10, low_stock_threshold: 2 });
      expect(stale.status).toBe(409);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 9, reserved: 0 });
      // Threshold-only edits don't touch stock; null clears it
      expect((await edit({ low_stock_threshold: null })).status).toBe(200);
      const inv = await m().InventoryModel.findByPk(s.inventory.id);
      expect(inv.low_stock_threshold).toBeNull();
      expect(inv.stock_quantity).toBe(9);
      // With the current figure it saves
      expect((await edit({ stock_quantity: 12, expected_stock_quantity: 9 })).status).toBe(200);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 12, reserved: 0 });
    });

    it('digital sales and services leave no stock history', async () => {
      const s = await shop({ stock: 10 });
      await s.product.update({ product_type: 'digital' });
      const upload = await http()
        .post(`/api/v1/vendors/${s.vendor.id}/products/${s.product.id}/files/variants/${s.variant.id}`)
        .set('Authorization', `Bearer ${s.token}`)
        .attach('file', Buffer.from('%PDF-1.4 x'), { filename: 'Book.pdf', contentType: 'application/pdf' });
      expect(upload.status).toBe(201);
      const buyer = await addToCart(s, 1);
      await checkout(buyer);
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      expect(await stockOf(s.inventory.id)).toEqual({ stock: 10, reserved: 0 });
      expect(await movementsOf(s.variant.id)).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------ history API

  describe('movement history', () => {
    it('filters by type, product, search and date; paginates newest first', async () => {
      const s = await shop({ stock: 10 });
      await adjust(s, { type: 'increase', quantity: 1, reason: 'new_stock' });
      await adjust(s, { type: 'decrease', quantity: 1, reason: 'lost' });
      await adjust(s, { type: 'increase', quantity: 2, reason: 'new_stock' });

      const all = await get(s, s.vendor.id, '/movements?limit=2');
      expect(all.status).toBe(200);
      expect(all.body.meta.pagination).toMatchObject({ totalItems: 3, totalPages: 2 });
      expect(all.body.data[0].stock_change).toBe(2);
      expect(all.body.data[0]).toMatchObject({ product_name: s.product.name, sku: s.variant.sku, actor: { type: 'vendor_user', id: s.owner.id } });
      expect(all.body.data[0].actor.name).toBeTruthy();

      expect((await get(s, s.vendor.id, '/movements?movement_type=manual_deduction')).body.meta.pagination.totalItems).toBe(1);
      expect((await get(s, s.vendor.id, '/movements?movement_type=manual_deduction,manual_addition')).body.meta.pagination.totalItems).toBe(3);
      expect((await get(s, s.vendor.id, `/movements?product_id=${s.product.id}&search=${encodeURIComponent(s.variant.sku)}`)).body.meta.pagination.totalItems).toBe(3);
      expect((await get(s, s.vendor.id, '/movements?from=2000-01-01&to=2000-12-31')).body.meta.pagination.totalItems).toBe(0);
      expect((await get(s, s.vendor.id, '/movements?movement_type=delete_all')).status).toBe(400);
    });

    it('history is append-only: no route edits it and the database refuses', async () => {
      const s = await shop();
      await adjust(s, { type: 'increase', quantity: 1, reason: 'new_stock' });
      const [row] = await movementsOf(s.variant.id);
      for (const method of ['patch', 'put', 'delete'] as const) {
        const res = await (http() as any)[method](`/api/v1/vendors/${s.vendor.id}/inventory/movements/${row.id}`).set('Authorization', `Bearer ${s.token}`);
        expect(res.status).toBe(404);
      }
      await expect(t.sequelize.query(`UPDATE inventory_movements SET stock_change = 99 WHERE id = ${row.id}`)).rejects.toThrow(/append-only/);
      await expect(t.sequelize.query(`DELETE FROM inventory_movements WHERE id = ${row.id}`)).rejects.toThrow(/append-only/);
      await expect(
        t.sequelize.query(`INSERT INTO inventory_movements (variant_id, product_id, vendor_id, movement_type, stock_before, stock_change, stock_after, reserved_before, reserved_change, reserved_after, actor_type)
          VALUES (1, 1, 1, 'sale', 5, -1, 9, 0, 0, 0, 'system')`),
      ).rejects.toThrow(/inv_mov_stock_adds_up/);
    });
  });
});
