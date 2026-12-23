/**
 * Vendor list filters and summaries: orders, bookings, deliveries, products
 * and earnings. Counts come from SQL over every matching row, filters combine,
 * bad filters are refused, and nothing of another vendor is ever reachable.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { deliver, lagosDate, login, makeCustomer, makeMember, makeProduct, makeService, paidOrder } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';

describe('vendor list filters and summaries', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;
  const get = (token: string, path: string) =>
    request(t.app.getHttpServer()).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  /** Another product (with stock) in the shop's store. */
  async function addProduct(shop: any, extra: Record<string, any> = {}) {
    const u = randomUUID().slice(0, 8);
    const product = await m().ProductModel.create(
      { name: `Extra ${u}`, slug: `extra-${u}`, store_id: shop.store.id, vendor_id: shop.vendor.id, status: 'published', product_type: 'simple', is_active: true, ...extra },
      { validate: false },
    );
    const variant = await m().ProductVariantModel.create(
      { product_id: product.id, vendor_id: shop.vendor.id, store_id: shop.store.id, sku: `SKU-${u}`, price: 3000, weight: 1 },
      { validate: false },
    );
    await m().InventoryModel.create({ variant_id: variant.id, store_id: shop.store.id, stock_quantity: 50, reserved_quantity: 0 });
    return { product, variant };
  }

  /** A second store for the vendor. */
  async function addStore(shop: any) {
    const u = randomUUID().slice(0, 8);
    return m().StoreModel.create({ vendor_id: shop.vendor.id, name: `Branch ${u}`, slug: `branch-${u}`, status: 'active' }, { validate: false });
  }

  describe('orders', () => {
    it('counts orders, not their items, and pages by order', async () => {
      const shop = await makeProduct(t.sequelize, { price: 5000, stock: 50 });
      const extra = await addProduct(shop);
      const buyer = await makeCustomer(t.sequelize);
      const cart = t.app.get(CartService);
      for (const [product, variant] of [[shop.product, shop.variant], [extra.product, extra.variant]]) {
        await cart.addToCart(buyer.customer.id, { product_id: product.id, product_variant_id: variant.id, store_id: shop.store.id, quantity: 1 } as any);
      }
      const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
      expect(orders).toHaveLength(1);
      await paidOrder(t, { shop });
      const owner = await login(t.app, shop.owner.email);

      const res = await get(owner, `/vendors/${shop.vendor.id}/orders?limit=1`);
      expect(res.status).toBe(200);
      expect(res.body.meta.pagination).toMatchObject({ totalItems: 2, totalPages: 2, itemsPerPage: 1 });
      expect(res.body.data).toHaveLength(1);
      const all = await get(owner, `/vendors/${shop.vendor.id}/orders`);
      const multi = all.body.data.find((o: any) => o.id === orders[0].id);
      expect(multi.items).toHaveLength(2);
    });

    it('filters combine: status list, search, mode, store, dates and sort; the summary follows them', async () => {
      const first = await paidOrder(t, { price: 4000 });
      const shop = first.shop;
      const v = shop.vendor.id;
      const second = await paidOrder(t, { price: 4000, quantity: 3, shop });
      // An unpaid one.
      const buyer = await makeCustomer(t.sequelize);
      await t.app.get(CartService).addToCart(buyer.customer.id, { product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1 } as any);
      const { orders: [unpaid] } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
      const owner = await login(t.app, shop.owner.email);
      const ids = (res: request.Response) => res.body.data.map((o: any) => o.id).sort();

      expect(ids(await get(owner, `/vendors/${v}/orders?status=pending_payment`))).toEqual([unpaid.id]);
      expect(ids(await get(owner, `/vendors/${v}/orders?status=paid,confirmed,processing`))).toEqual([first.order.id, second.order.id].sort());
      expect(ids(await get(owner, `/vendors/${v}/orders?search=${second.order.order_reference.slice(-6)}`))).toEqual([second.order.id]);
      expect(ids(await get(owner, `/vendors/${v}/orders?search=${encodeURIComponent(first.buyer.user.email.toUpperCase())}`))).toEqual([first.order.id]);
      expect(ids(await get(owner, `/vendors/${v}/orders?search=%25`))).toEqual([]);
      expect(ids(await get(owner, `/vendors/${v}/orders?fulfillment_mode=pickup`))).toEqual([]);
      expect(ids(await get(owner, `/vendors/${v}/orders?fulfillment_mode=delivery&status=confirmed`))).toHaveLength(2);
      expect(ids(await get(owner, `/vendors/${v}/orders?from=${lagosDate(0)}&to=${lagosDate(0)}`))).toHaveLength(3);
      expect(ids(await get(owner, `/vendors/${v}/orders?from=${lagosDate(1)}`))).toEqual([]);
      const byTotal = await get(owner, `/vendors/${v}/orders?sort=total_amount&order=desc&status=confirmed`);
      expect(byTotal.body.data[0].id).toBe(second.order.id);

      const branch = await addStore(shop);
      expect(ids(await get(owner, `/vendors/${v}/orders?store_id=${branch.id}`))).toEqual([]);
      expect(ids(await get(owner, `/vendors/${v}/orders?store_id=${shop.store.id}`))).toHaveLength(3);

      const summary = (await get(owner, `/vendors/${v}/orders/summary`)).body.data;
      expect(summary.total).toBe(3);
      expect(summary.by_status).toMatchObject({ pending_payment: 1, confirmed: 2, completed: 0 });
      expect(summary.groups).toEqual({ unpaid: 1, to_fulfil: 2, ready_for_pickup: 0, on_the_way: 0, completed: 0, cancelled_refunded: 0 });
      const searched = (await get(owner, `/vendors/${v}/orders/summary?search=${second.order.order_reference}`)).body.data;
      expect(searched.total).toBe(1);
      const sales = await get(owner, `/vendors/${v}/orders/sales?days=7&store_id=${branch.id}`);
      expect(sales.body.data.totals.orders).toBe(0);
    });

    it('refuses bad filters and never reaches another vendor', async () => {
      const mine = await paidOrder(t);
      const theirs = await paidOrder(t);
      const v = mine.shop.vendor.id;
      const owner = await login(t.app, mine.shop.owner.email);

      for (const q of ['status=bogus', 'status=paid,bogus', 'fulfillment_mode=teleport', 'from=2026-13-01', 'from=2026-02-30', 'from=2026-12-10&to=2026-12-01', 'sort=customer', 'order=sideways', 'limit=500']) {
        expect([q, (await get(owner, `/vendors/${v}/orders?${q}`)).status]).toEqual([q, 400]);
      }
      expect((await get(owner, `/vendors/${v}/orders?store_id=${theirs.shop.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/orders/summary?store_id=${theirs.shop.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/orders/sales?store_id=${theirs.shop.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${theirs.shop.vendor.id}/orders/summary`)).status).toBe(404);
      const found = await get(owner, `/vendors/${v}/orders?search=${theirs.order.order_reference}`);
      expect(found.body.data).toEqual([]);

      const viewer = await login(t.app, (await makeMember(t.sequelize, v, ['order:view'])).email);
      const outsider = await login(t.app, (await makeMember(t.sequelize, v, ['finance:view'])).email);
      expect((await get(viewer, `/vendors/${v}/orders/summary`)).status).toBe(200);
      expect((await get(outsider, `/vendors/${v}/orders/summary`)).status).toBe(403);
    });
  });

  describe('bookings', () => {
    async function book(shop: any, days: number, time: string) {
      const buyer = await makeCustomer(t.sequelize);
      const token = await login(t.app, buyer.user.email);
      const add = await request(t.app.getHttpServer()).post('/api/v1/cart').set('Authorization', `Bearer ${token}`).send({
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
        booking_date: lagosDate(days), start_time: time,
      });
      expect(add.status).toBe(201);
      const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
      await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
      const booking = await m().ServiceBookingModel.findOne({ where: { customer_id: buyer.customer.id } });
      return { buyer, booking, order: await m().OrderModel.findByPk(orders[0].id) };
    }

    it('pages, filters and counts bookings over every row', async () => {
      const shop = await makeService(t.sequelize, { capacity: 5 });
      const v = shop.vendor.id;
      const a = await book(shop, 2, '10:00');
      const b = await book(shop, 3, '11:00');
      const c = await book(shop, 3, '12:00');
      const today = await book(shop, 4, '13:00');
      await today.booking.update({ booking_date: lagosDate(0) });
      await c.booking.update({ status: 'cancelled', cancelled_at: new Date() });
      const past = await book(shop, 5, '09:00');
      await past.booking.update({ booking_date: lagosDate(-2), status: 'completed' });
      const owner = await login(t.app, shop.owner.email);
      const ids = (res: request.Response) => res.body.data.map((x: any) => x.id);

      const page1 = await get(owner, `/vendors/${v}/bookings?limit=2`);
      expect(page1.status).toBe(200);
      expect(page1.body.meta.pagination).toMatchObject({ totalItems: 4, totalPages: 2 });
      expect(ids(page1)).toEqual([today.booking.id, a.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?limit=2&page=2`))).toEqual([b.booking.id, c.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?date=${lagosDate(3)}`))).toEqual([b.booking.id, c.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?from=${lagosDate(-7)}&to=${lagosDate(-1)}`))).toEqual([past.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?status=cancelled,completed&from=${lagosDate(-7)}`))).toEqual([past.booking.id, c.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?search=${encodeURIComponent(b.buyer.user.email)}`))).toEqual([b.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?search=${b.order.order_reference}`))).toEqual([b.booking.id]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?search=${encodeURIComponent(shop.product.name)}&limit=10`))).toHaveLength(4);
      expect(ids(await get(owner, `/vendors/${v}/bookings?product_id=${shop.product.id + 100000}`))).toEqual([]);
      expect(ids(await get(owner, `/vendors/${v}/bookings?order=desc`))[0]).toBe(c.booking.id);

      const summary = (await get(owner, `/vendors/${v}/bookings/summary`)).body.data;
      expect(summary).toEqual({
        total: 4,
        by_status: { confirmed: 3, in_progress: 0, completed: 0, cancelled: 1, no_show: 0 },
        today: 1,
        upcoming: 3,
      });
      const ranged = (await get(owner, `/vendors/${v}/bookings/summary?from=${lagosDate(-7)}&to=${lagosDate(-1)}`)).body.data;
      expect(ranged).toMatchObject({ total: 1, by_status: { completed: 1 }, today: 1, upcoming: 3 });
    });

    it('refuses bad filters and keeps to the vendor', async () => {
      const mine = await makeService(t.sequelize);
      const theirs = await makeService(t.sequelize);
      const other = await book(theirs, 2, '10:00');
      const owner = await login(t.app, mine.owner.email);
      const v = mine.vendor.id;
      for (const q of ['status=held', 'status=bogus', 'from=tomorrow', `date=${lagosDate(1)}&from=${lagosDate(0)}`, 'from=2026-12-10&to=2026-12-01', 'limit=101']) {
        expect([q, (await get(owner, `/vendors/${v}/bookings?${q}`)).status]).toEqual([q, 400]);
      }
      expect((await get(owner, `/vendors/${v}/bookings?store_id=${theirs.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/bookings/summary?store_id=${theirs.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/bookings?product_id=${theirs.product.id}`)).body.data).toEqual([]);
      expect((await get(owner, `/vendors/${v}/bookings?search=${other.order.order_reference}`)).body.data).toEqual([]);
      expect((await get(owner, `/vendors/${v}/bookings/summary`)).body.data.total).toBe(0);
    });
  });

  describe('deliveries', () => {
    it('counts the board in one call, pages it, and filters by store and reference', async () => {
      const first = await paidOrder(t);
      const shop = first.shop;
      const v = shop.vendor.id;
      const second = await paidOrder(t, { shop });
      const third = await paidOrder(t, { shop });
      await m().ShipmentModel.update({ rider_requested_at: new Date() }, { where: { order_id: second.order.id } });
      await first.orders.fulfillOrder(third.order.id);
      await first.orders.shipOrder(third.order.id, 'TRK-9', 'GIG');
      const owner = await login(t.app, shop.owner.email);

      const summary = (await get(owner, `/vendors/${v}/deliveries/summary`)).body.data;
      expect(summary).toEqual({ to_dispatch: 2, awaiting_pickup: 0, out_for_delivery: 1, rider_requested: 1 });
      const page = await get(owner, `/vendors/${v}/deliveries?state=to_dispatch&limit=1`);
      expect(page.body.meta.pagination).toMatchObject({ totalItems: 2, totalPages: 2 });
      expect(page.body.data[0].order_id).toBe(first.order.id);
      const found = await get(owner, `/vendors/${v}/deliveries?state=to_dispatch&search=${second.order.order_reference}`);
      expect(found.body.data.map((x: any) => x.order_id)).toEqual([second.order.id]);
      const branch = await addStore(shop);
      expect((await get(owner, `/vendors/${v}/deliveries/summary?store_id=${branch.id}`)).body.data.to_dispatch).toBe(0);

      const other = await paidOrder(t);
      expect((await get(owner, `/vendors/${v}/deliveries/summary?store_id=${other.shop.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/deliveries?search=${other.order.order_reference}`)).body.data).toEqual([]);
    });
  });

  describe('products', () => {
    it('counts by status, type, hidden and taken down; filters combine', async () => {
      const shop = await makeProduct(t.sequelize);
      const v = shop.vendor.id;
      const draft = await addProduct(shop, { status: 'draft' });
      const hidden = await addProduct(shop, { is_active: false });
      const removed = await addProduct(shop, { removed_at: new Date(), review_requested_at: new Date() });
      const digital = await addProduct(shop, { product_type: 'digital' });
      const service = await addProduct(shop, { product_type: 'service' });
      const gone = await addProduct(shop);
      await gone.product.destroy();
      const owner = await login(t.app, shop.owner.email);
      const ids = (res: request.Response) => res.body.data.map((x: any) => x.id).sort((x: number, y: number) => x - y);

      const summary = (await get(owner, `/vendors/${v}/products/summary`)).body.data;
      expect(summary).toEqual({
        total: 6,
        by_status: { draft: 1, pending: 0, published: 5, out_of_stock: 0, discontinued: 0, archived: 0 },
        by_type: { physical: 4, digital: 1, service: 1 },
        hidden: 1,
        removed: 1,
        review_requested: 1,
      });
      expect(ids(await get(owner, `/vendors/${v}/products?type_group=physical&limit=50`))).toEqual(
        [shop.product.id, draft.product.id, hidden.product.id, removed.product.id].sort((x, y) => x - y),
      );
      expect(ids(await get(owner, `/vendors/${v}/products?type_group=service`))).toEqual([service.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?type_group=digital&product_type=digital`))).toEqual([digital.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?type_group=digital&product_type=simple`))).toEqual([]);
      expect(ids(await get(owner, `/vendors/${v}/products?is_active=false`))).toEqual([hidden.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?removed=true`))).toEqual([removed.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?review_requested=true`))).toEqual([removed.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?review_requested=false&limit=50`))).not.toContain(removed.product.id);
      expect(ids(await get(owner, `/vendors/${v}/products?status=draft,archived`))).toEqual([draft.product.id]);
      expect(ids(await get(owner, `/vendors/${v}/products?search=${encodeURIComponent('_')}`))).toEqual([]);

      for (const q of ['is_active=yes', 'removed=1', 'status=bogus', 'type_group=food']) {
        expect([q, (await get(owner, `/vendors/${v}/products?${q}`)).status]).toEqual([q, 400]);
      }
      const theirs = await makeProduct(t.sequelize);
      expect((await get(owner, `/vendors/${v}/products?store_id=${theirs.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${v}/products/summary?store_id=${theirs.store.id}`)).status).toBe(404);
      const branch = await addStore(shop);
      expect((await get(owner, `/vendors/${v}/products/summary?store_id=${branch.id}`)).body.data.total).toBe(0);
      const orderOnly = await login(t.app, (await makeMember(t.sequelize, v, ['order:view'])).email);
      expect((await get(orderOnly, `/vendors/${v}/products/summary`)).status).toBe(403);
    });
  });

  describe('earnings', () => {
    it('sums ledger entries for a period by type, from the ledger not order totals', async () => {
      const p = await paidOrder(t, { price: 10000 });
      const v = p.shop.vendor.id;
      await deliver(p.orders, p.order.id);
      const owner = await login(t.app, p.shop.owner.email);
      const sale = await m().VendorLedgerEntryModel.findOne({ where: { order_id: p.order.id, type: 'sale' } });
      expect(Number(sale.amount)).toBeLessThan(Number(p.order.total_amount));
      await m().VendorLedgerEntryModel.create({ vendor_id: v, type: 'adjustment', amount: '-500.00', available_at: new Date(), description: 'Fix' });

      const s = (await get(owner, `/vendors/${v}/earnings/summary?from=${lagosDate(0)}&to=${lagosDate(0)}`)).body.data;
      expect(s.from).toBe(lagosDate(0));
      expect(s.totals).toEqual([
        { currency: 'NGN', sales: Number(sale.amount), refunds: 0, adjustments: -500, payouts: 0, net: Number(sale.amount) - 500, entries: 2 },
      ]);
      expect(s.payouts).toEqual([]);
      expect((await get(owner, `/vendors/${v}/earnings/summary?from=${lagosDate(1)}`)).body.data.totals).toEqual([]);
      const store = (await get(owner, `/vendors/${v}/earnings/summary?store_id=${p.shop.store.id}`)).body.data;
      expect(store.totals[0]).toMatchObject({ sales: Number(sale.amount), adjustments: 0, entries: 1 });
      const branch = await addStore(p.shop);
      expect((await get(owner, `/vendors/${v}/earnings/summary?store_id=${branch.id}`)).body.data.totals).toEqual([]);

      const ledger = await get(owner, `/vendors/${v}/ledger?type=adjustment`);
      expect(ledger.body.data.map((e: any) => e.type)).toEqual(['adjustment']);
      expect((await get(owner, `/vendors/${v}/ledger?state=pending`)).body.data.map((e: any) => e.type)).toEqual(['sale']);
      expect((await get(owner, `/vendors/${v}/ledger?state=available`)).body.data.map((e: any) => e.type)).toEqual(['adjustment']);
      expect((await get(owner, `/vendors/${v}/ledger?from=${lagosDate(1)}`)).body.meta.pagination.totalItems).toBe(0);
      expect((await get(owner, `/vendors/${v}/payouts?status=paid,requested`)).status).toBe(200);

      for (const path of ['ledger?type=bonus', 'ledger?state=soon', 'payouts?status=lost', 'earnings/summary?from=2026-12-10&to=2026-12-01']) {
        expect([path, (await get(owner, `/vendors/${v}/${path}`)).status]).toEqual([path, 400]);
      }
      const other = await paidOrder(t);
      expect((await get(owner, `/vendors/${v}/earnings/summary?store_id=${other.shop.store.id}`)).status).toBe(404);
      expect((await get(owner, `/vendors/${other.shop.vendor.id}/earnings/summary`)).status).toBe(404);
      const seller = await login(t.app, (await makeMember(t.sequelize, v, ['order:view'])).email);
      expect((await get(seller, `/vendors/${v}/earnings/summary`)).status).toBe(403);
    });
  });
});
