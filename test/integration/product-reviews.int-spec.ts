/**
 * Verified-purchase product reviews: who may review, one per order item,
 * ratings kept right through edits, moderation and concurrent submissions,
 * and who can see or change what.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, makeMember, makeProduct, paidOrder } from './fixtures';

type Shop = Awaited<ReturnType<typeof makeProduct>>;

describe('product reviews', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;
  const m = () => t.sequelize.models as any;
  const as = (token: string) => (req: request.Test) => req.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    delete process.env.REVIEWS_TOP_RATED_MIN_REVIEWS;
    await t?.close();
  });

  /** A paid order of the shop's product (a new shop unless given), delivered unless told not to. */
  async function bought(opts: { shop?: Shop; delivered?: boolean } = {}) {
    const { order, buyer, orders, shop } = await paidOrder(t, { shop: opts.shop });
    if (opts.delivered !== false) await deliver(orders, order.id);
    const item = await m().OrderItemModel.findOne({ where: { order_id: order.id } });
    const token = await login(t.app, buyer.user.email);
    const url = `/api/v1/orders/${order.id}/items/${item.id}/review`;
    return { order, buyer, orders, shop, item, token, url };
  }

  const review = (b: { token: string; url: string }, body: Record<string, unknown>) =>
    as(b.token)(http().post(b.url)).send(body);

  /** Another product of the same business and store. */
  async function sibling(shop: Shop): Promise<Shop> {
    const u = randomUUID().slice(0, 8);
    const product = await m().ProductModel.create(
      { name: `Other ${u}`, slug: `other-${u}`, store_id: shop.store.id, vendor_id: shop.vendor.id, status: 'published', product_type: 'simple', is_active: true },
      { validate: false },
    );
    const variant = await m().ProductVariantModel.create(
      { product_id: product.id, vendor_id: shop.vendor.id, store_id: shop.store.id, sku: `SKU-${u}`, price: 5000, weight: 1 },
      { validate: false },
    );
    const inventory = await m().InventoryModel.create(
      { variant_id: variant.id, store_id: shop.store.id, stock_quantity: 100, reserved_quantity: 0 },
      { validate: false },
    );
    return { ...shop, product, variant, inventory };
  }

  const product = (id: number) => m().ProductModel.findByPk(id, { raw: true });
  const vendor = (id: number) => m().VendorModel.findByPk(id, { raw: true });
  const stars = (row: any) => [1, 2, 3, 4, 5].map((s) => Number(row[`rating_count_${s}`]));

  describe('who may review', () => {
    it('the customer reviews a delivered item: published at once, counted in the ratings', async () => {
      const b = await bought();
      await b.buyer.user.update({ first_name: 'adaeze', last_name: 'okafor' });
      const res = await review(b, { rating: 4, title: '  Lovely  ', content: 'Fits well.\n\n\n\nWould buy again.' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ rating: 4, title: 'Lovely', content: 'Fits well.\n\nWould buy again.', status: 'published' });

      const row = await m().ReviewModel.findByPk(res.body.data.id, { raw: true });
      expect(row).toMatchObject({
        customer_id: b.buyer.customer.id, user_id: b.buyer.user.id, order_id: b.order.id, order_item_id: b.item.id,
        product_id: b.shop.product.id, variant_id: b.shop.variant.id, vendor_id: b.shop.vendor.id, store_id: b.shop.store.id,
        is_verified: true, status: 'published',
      });
      const p = await product(b.shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 4]);
      expect(stars(p)).toEqual([0, 0, 0, 1, 0]);

      const items = await as(b.token)(http().get(`/api/v1/orders/${b.order.id}/reviews`));
      expect(items.status).toBe(200);
      expect(items.body.data.items[0]).toMatchObject({
        order_item_id: b.item.id, product_id: b.shop.product.id, can_review: false, reason: 'already_reviewed', can_edit: true,
        review: { rating: 4, status: 'published' },
      });

      // Public: first name and last initial, nothing about the account or order
      const pub = await http().get(`/api/v1/reviews?product_id=${b.shop.product.id}`);
      expect(pub.status).toBe(200);
      expect(pub.body.data[0]).toMatchObject({ rating: 4, reviewer_name: 'Adaeze O.', verified_purchase: true });
      const text = JSON.stringify(pub.body);
      for (const secret of [b.buyer.user.email, b.buyer.user.username, `"order_id"`, `"customer_id"`, `"user_id"`]) {
        expect(text).not.toContain(secret);
      }
    });

    it('not before delivery, not for a cancelled order, not someone else\'s, not signed out', async () => {
      const pending = await bought({ delivered: false });
      const early = await review(pending, { rating: 5 });
      expect(early.status).toBe(400);
      expect(early.body.message).toMatch(/once it has been delivered/);
      const state = await as(pending.token)(http().get(`/api/v1/orders/${pending.order.id}/reviews`));
      expect(state.body.data.items[0]).toMatchObject({ can_review: false, reason: 'not_delivered' });

      await pending.orders.cancelOrder(pending.order.id, 'changed my mind', 'customer', pending.buyer.customer.id);
      const cancelled = await review(pending, { rating: 5 });
      expect(cancelled.status).toBe(400);
      expect(cancelled.body.message).toMatch(/cancelled or refunded/);

      const b = await bought();
      const stranger = await makeCustomer(t.sequelize);
      const theirs = await as(await login(t.app, stranger.user.email))(http().post(b.url)).send({ rating: 1 });
      expect(theirs.status).toBe(404);
      expect((await as(await login(t.app, stranger.user.email))(http().get(`/api/v1/orders/${b.order.id}/reviews`))).status).toBe(404);
      // An item of another order under this order's id
      const other = await bought();
      const wrongOrder = await as(b.token)(http().post(`/api/v1/orders/${b.order.id}/items/${other.item.id}/review`)).send({ rating: 3 });
      expect(wrongOrder.status).toBe(404);
      expect((await http().post(b.url).send({ rating: 5 })).status).toBe(401);
      expect(await m().ReviewModel.count({ where: { order_item_id: [pending.item.id, b.item.id, other.item.id] } })).toBe(0);
    });

    it('not when the product was taken down', async () => {
      const b = await bought();
      await b.shop.product.update({ removed_at: new Date(), removed_reason: 'test' });
      const res = await review(b, { rating: 5 });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/no longer available/);
    });

    it('validates stars and text', async () => {
      const b = await bought();
      for (const body of [{}, { rating: 0 }, { rating: 6 }, { rating: 3.5 }, { rating: 'five' },
        { rating: 4, content: 'x'.repeat(2001) }, { rating: 4, title: 't'.repeat(121) }, { rating: 4, content: 'bad\u0000byte' }]) {
        const res = await review(b, body);
        expect([body, res.status]).toEqual([body, 400]);
      }
      expect(await m().ReviewModel.count({ where: { order_item_id: b.item.id } })).toBe(0);
    });

    it('a digital purchase can be reviewed once the order is complete', async () => {
      const shop = await makeProduct(t.sequelize, { price: 5000, stock: 100 });
      await shop.product.update({ product_type: 'digital' });
      const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
      const up = await as(await login(t.app, shop.owner.email))(
        http().post(`/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}/files/variants/${shop.variant.id}`),
      ).attach('file', PDF, { filename: 'book.pdf', contentType: 'application/pdf' });
      expect(up.status).toBeLessThan(300);
      const b = await bought({ shop, delivered: false });
      expect((await m().OrderModel.findByPk(b.order.id)).status).toBe('completed');
      expect((await review(b, { rating: 5, content: 'Useful book' })).status).toBe(201);
    });
  });

  describe('one review per item', () => {
    it('a second review of the item is 409', async () => {
      const b = await bought();
      expect((await review(b, { rating: 5 })).status).toBe(201);
      const again = await review(b, { rating: 1 });
      expect(again.status).toBe(409);
      expect(again.body.message).toMatch(/already reviewed/);
      const p = await product(b.shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 5]);
    });

    it('several tabs submitting at once: one review, counted once', async () => {
      const b = await bought();
      const results = await Promise.all([5, 4, 3, 2, 1].map((rating) => review(b, { rating })));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
      expect(await m().ReviewModel.count({ where: { order_item_id: b.item.id } })).toBe(1);
      const p = await product(b.shop.product.id);
      expect(p.total_ratings).toBe(1);
      expect(stars(p).reduce((a, c) => a + c, 0)).toBe(1);
    });

    it('many customers reviewing one product at once: every review counted', async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const buyers = [];
      for (let i = 0; i < 6; i++) buyers.push(await bought({ shop }));
      const ratings = [5, 5, 4, 3, 2, 1];
      const results = await Promise.all(buyers.map((b, i) => review(b, { rating: ratings[i] })));
      expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
      const p = await product(shop.product.id);
      expect(p.total_ratings).toBe(6);
      expect(Number(p.average_rating)).toBe(3.33);
      expect(stars(p)).toEqual([1, 1, 1, 1, 2]);
      const v = await vendor(shop.vendor.id);
      expect([v.total_reviews, v.total_ratings, Number(v.rating_average)]).toEqual([6, 6, 3.33]);
    });

    it('the customer edits their own review; ratings follow; nobody else can', async () => {
      const b = await bought();
      const created = await review(b, { rating: 4, content: 'Good' });
      const id = created.body.data.id;
      const edit = await as(b.token)(http().patch(`/api/v1/reviews/mine/${id}`)).send({ rating: 2, content: 'Broke after a week' });
      expect(edit.status).toBe(200);
      expect(edit.body.data).toMatchObject({ rating: 2, content: 'Broke after a week', status: 'published' });
      const p = await product(b.shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 2]);
      expect(stars(p)).toEqual([0, 1, 0, 0, 0]);

      const stranger = await makeCustomer(t.sequelize);
      const theirs = await as(await login(t.app, stranger.user.email))(http().patch(`/api/v1/reviews/mine/${id}`)).send({ rating: 5 });
      expect(theirs.status).toBe(404);
      expect((await as(b.token)(http().patch(`/api/v1/reviews/mine/${id}`)).send({ rating: 9 })).status).toBe(400);

      const mine = await as(b.token)(http().get('/api/v1/reviews/mine'));
      expect(mine.status).toBe(200);
      expect(mine.body.data).toHaveLength(1);
      expect(mine.body.data[0]).toMatchObject({ id, rating: 2, product: { id: b.shop.product.id } });
    });

    it('customers cannot set aggregates, status or links through the review body', async () => {
      const b = await bought();
      const other = await makeProduct(t.sequelize);
      const res = await review(b, {
        rating: 3, status: 'hidden', product_id: other.product.id, vendor_id: other.vendor.id,
        average_rating: 5, total_ratings: 999, is_verified: false, helpful_count: 50,
      });
      expect(res.status).toBe(201);
      const row = await m().ReviewModel.findByPk(res.body.data.id, { raw: true });
      expect(row).toMatchObject({ status: 'published', product_id: b.shop.product.id, vendor_id: b.shop.vendor.id, helpful_count: 0, is_verified: true });
      const p = await product(b.shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 3]);
      expect((await product(other.product.id)).total_ratings).toBe(0);
      const edit = await as(b.token)(http().patch(`/api/v1/reviews/mine/${row.id}`)).send({ status: 'removed', rating: 4, total_ratings: 0 });
      expect(edit.status).toBe(200);
      expect((await m().ReviewModel.findByPk(row.id)).status).toBe('published');
    });
  });

  describe('ratings', () => {
    it("a business's rating averages its reviews, not its products' averages", async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const second = await sibling(shop);
      for (const rating of [5, 4]) await review(await bought({ shop }), { rating });
      await review(await bought({ shop: second }), { rating: 1 });
      const v = await vendor(shop.vendor.id);
      // (5 + 4 + 1) / 3 = 3.33, not (4.5 + 1) / 2 = 2.75
      expect(Number(v.rating_average)).toBe(3.33);
      expect([v.total_reviews, v.total_ratings]).toEqual([3, 3]);
      expect(stars(v)).toEqual([1, 0, 0, 1, 1]);

      const summary = await http().get(`/api/v1/reviews/summary?vendor_id=${shop.vendor.id}`);
      expect(summary.body.data).toMatchObject({ average_rating: 3.33, review_count: 3, distribution: { 5: 1, 4: 1, 3: 0, 2: 0, 1: 1 } });
      const feed = await http().get(`/api/v1/reviews?vendor_id=${shop.vendor.id}&sort=highest`);
      expect(feed.body.data.map((r: any) => r.rating)).toEqual([5, 4, 1]);
      expect(feed.body.data[2].product).toMatchObject({ id: second.product.id, path: `/product/${second.product.slug}` });

      // Product cards and pages show the stored figures
      const card = await http().get(`/api/v1/products/${shop.product.id}`);
      expect(card.body.data).toMatchObject({ rating: 4.5, review_count: 2 });
    });

    it('hiding and restoring a review takes it out of and back into the ratings; removing is final', async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const one = await review(await bought({ shop }), { rating: 5, content: 'Great' });
      const two = await bought({ shop });
      const bad = await review(two, { rating: 1, content: 'Spam spam' });
      const admin = as(adminToken);
      const base = `/api/v1/admin/reviews/${bad.body.data.id}`;

      expect((await admin(http().post(`${base}/hide`)).send({})).status).toBe(400);
      const hidden = await admin(http().post(`${base}/hide`)).send({ reason: 'Not about the product' });
      expect(hidden.status).toBe(200);
      expect(hidden.body.data).toMatchObject({ status: 'hidden', moderation: { reason: 'Not about the product' } });
      let p = await product(shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 5]);
      expect(stars(p)).toEqual([0, 0, 0, 0, 1]);
      expect(Number((await vendor(shop.vendor.id)).rating_average)).toBe(5);
      const pub = await http().get(`/api/v1/reviews?product_id=${shop.product.id}`);
      expect(pub.body.data.map((r: any) => r.id)).toEqual([one.body.data.id]);
      // The customer still sees it, marked
      const mine = await as(two.token)(http().get('/api/v1/reviews/mine'));
      expect(mine.body.data[0]).toMatchObject({ status: 'hidden', hidden_by_ojalanta: true });

      const restored = await admin(http().post(`${base}/restore`)).send({});
      expect(restored.status).toBe(200);
      p = await product(shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([2, 3]);

      const removed = await admin(http().post(`${base}/remove`)).send({ reason: 'Abusive language' });
      expect(removed.status).toBe(200);
      p = await product(shop.product.id);
      expect([p.total_ratings, Number(p.average_rating)]).toEqual([1, 5]);
      expect((await admin(http().post(`${base}/restore`)).send({})).status).toBe(400);
      // Final for the customer too: no edit, no second review
      expect((await as(two.token)(http().patch(`/api/v1/reviews/mine/${bad.body.data.id}`)).send({ rating: 5 })).status).toBe(400);
      expect((await review(two, { rating: 5 })).status).toBe(409);

      // Audited: who, what, why, when
      const history = await admin(http().get(`${base}/history`));
      expect(history.body.data.map((h: any) => h.action)).toEqual(['review.remove', 'review.restore', 'review.hide']);
      const [last] = await m().AuditLogModel.findAll({ where: { entity: 'review', entity_id: bad.body.data.id }, order: [['id', 'DESC']], limit: 1 });
      expect(last).toMatchObject({ action: 'review.remove' });
      expect(last.new_values).toMatchObject({ status: 'removed', reason: 'Abusive language' });
      expect(Number(last.user_id)).toBe(Number(process.env.PLATFORM_ADMIN_USER_IDS));
      expect(last.created_at).toBeTruthy();
    });

    it('staff recalculation repairs figures that drifted', async () => {
      const b = await bought();
      await review(b, { rating: 4 });
      await m().ProductModel.update({ total_ratings: 40, average_rating: 1.5, rating_count_5: 9 }, { where: { id: b.shop.product.id } });
      await m().VendorModel.update({ rating_average: 4.9, total_reviews: 300 }, { where: { id: b.shop.vendor.id } });
      const res = await as(adminToken)(http().post('/api/v1/admin/reviews/recalculate'));
      expect(res.status).toBe(200);
      expect(res.body.data.products).toBeGreaterThanOrEqual(1);
      const p = await product(b.shop.product.id);
      expect([p.total_ratings, Number(p.average_rating), p.rating_count_5, p.rating_count_4]).toEqual([1, 4, 0, 1]);
      const v = await vendor(b.shop.vendor.id);
      expect([Number(v.rating_average), v.total_reviews]).toEqual([4, 1]);
    });
  });

  describe('vendors and staff', () => {
    it('vendors read their own reviews (published only) and cannot moderate or reach another business', async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const second = await sibling(shop);
      await review(await bought({ shop }), { rating: 5, content: 'Brilliant fabric' });
      await review(await bought({ shop: second }), { rating: 2, content: 'Too small' });
      const hidden = await review(await bought({ shop }), { rating: 1, content: 'hidden one' });
      await as(adminToken)(http().post(`/api/v1/admin/reviews/${hidden.body.data.id}/hide`)).send({ reason: 'Off topic' });

      const owner = as(await login(t.app, shop.owner.email));
      const base = `/api/v1/vendors/${shop.vendor.id}/reviews`;
      const all = await owner(http().get(base));
      expect(all.status).toBe(200);
      expect(all.body.data.map((r: any) => r.rating).sort()).toEqual([2, 5]);
      expect(JSON.stringify(all.body)).not.toContain('example.test');
      expect((await owner(http().get(`${base}?rating=5`))).body.data).toHaveLength(1);
      expect((await owner(http().get(`${base}?product_id=${second.product.id}`))).body.data[0].rating).toBe(2);
      expect((await owner(http().get(`${base}?search=fabric`))).body.data[0].rating).toBe(5);
      expect((await owner(http().get(`${base}?sort=lowest`))).body.data.map((r: any) => r.rating)).toEqual([2, 5]);
      const summary = await owner(http().get(`${base}/summary`));
      expect(summary.body.data).toMatchObject({ average_rating: 3.5, review_count: 2 });
      expect(summary.body.data.products.map((p: any) => p.id).sort()).toEqual([shop.product.id, second.product.id].sort());

      // A member with product:view may read; a member without it may not
      const reader = await makeMember(t.sequelize, shop.vendor.id, ['product:view']);
      expect((await as(await login(t.app, reader.email))(http().get(base))).status).toBe(200);

      const other = await makeProduct(t.sequelize);
      const otherOwner = as(await login(t.app, other.owner.email));
      expect((await otherOwner(http().get(base))).status).toBe(404);
      expect((await otherOwner(http().get(`/api/v1/vendors/${other.vendor.id}/reviews?product_id=${shop.product.id}`))).body.data).toHaveLength(0);

      // No moderation for vendors
      for (const action of ['hide', 'remove', 'restore']) {
        const res = await owner(http().post(`/api/v1/admin/reviews/${hidden.body.data.id}/${action}`)).send({ reason: 'mine' });
        expect(res.status).toBe(403);
      }
      for (const path of ['/api/v1/admin/reviews', '/api/v1/admin/reviews/summary']) {
        expect((await owner(http().get(path))).status).toBe(403);
        expect((await http().get(path)).status).toBe(401);
      }
      expect((await owner(http().post('/api/v1/admin/reviews/recalculate'))).status).toBe(403);
    });

    it('staff list, filter, summarise and open a review with its order', async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const b = await bought({ shop });
      const created = await review(b, { rating: 2, content: 'Unique staff search phrase' });
      const admin = as(adminToken);
      const list = await admin(http().get(`/api/v1/admin/reviews?vendor_id=${shop.vendor.id}&rating=2&status=published`));
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ id: created.body.data.id, customer: { email: b.buyer.user.email }, vendor: { id: shop.vendor.id } });
      expect((await admin(http().get('/api/v1/admin/reviews?search=Unique%20staff%20search'))).body.data[0].id).toBe(created.body.data.id);
      expect((await admin(http().get(`/api/v1/admin/reviews?vendor_id=${shop.vendor.id}&status=hidden`))).body.data).toHaveLength(0);
      expect((await admin(http().get('/api/v1/admin/reviews?from=2026-02-30'))).status).toBe(400);

      const summary = await admin(http().get(`/api/v1/admin/reviews/summary?vendor_id=${shop.vendor.id}`));
      expect(summary.body.data).toMatchObject({ total: 1, published: 1, hidden: 0, removed: 0, average_rating: 2, distribution: { 2: 1 } });

      const one = await admin(http().get(`/api/v1/admin/reviews/${created.body.data.id}`));
      expect(one.body.data).toMatchObject({
        rating: 2, status: 'published',
        order: { id: b.order.id, item: { id: b.item.id, quantity: 1 } },
        product: { id: shop.product.id }, vendor: { id: shop.vendor.id }, moderation: null,
      });
    });
  });

  describe('public lists and discovery', () => {
    it('product reviews: paginated, sorted, 404 for a product that is not public', async () => {
      const shop = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      for (const rating of [3, 5, 1]) await review(await bought({ shop }), { rating });
      const page1 = await http().get(`/api/v1/reviews?product_id=${shop.product.id}&limit=2&sort=highest`);
      expect(page1.body.data.map((r: any) => r.rating)).toEqual([5, 3]);
      expect(page1.body.meta.pagination).toMatchObject({ totalItems: 3, totalPages: 2, currentPage: 1 });
      const page2 = await http().get(`/api/v1/reviews?product_id=${shop.product.id}&limit=2&page=2&sort=highest`);
      expect(page2.body.data.map((r: any) => r.rating)).toEqual([1]);
      const newest = await http().get(`/api/v1/reviews?product_id=${shop.product.id}`);
      expect(newest.body.data.map((r: any) => r.rating)).toEqual([1, 5, 3]);
      expect((await http().get(`/api/v1/reviews?product_id=${shop.product.id}&rating=5`)).body.data).toHaveLength(1);
      expect((await http().get('/api/v1/reviews')).status).toBe(400);
      expect((await http().get(`/api/v1/reviews?product_id=${shop.product.id}&vendor_id=${shop.vendor.id}`)).status).toBe(400);

      await shop.product.update({ removed_at: new Date(), removed_reason: 'test' });
      expect((await http().get(`/api/v1/reviews?product_id=${shop.product.id}`)).status).toBe(404);
      expect((await http().get(`/api/v1/reviews/summary?product_id=${shop.product.id}`)).status).toBe(404);
    });

    it('Top Rated needs enough reviews to lead; minimum rating needs reviews; ties are stable', async () => {
      process.env.REVIEWS_TOP_RATED_MIN_REVIEWS = '3';
      const tag = `tr${randomUUID().slice(0, 6)}`;
      const name = async (shop: Shop, label: string) => shop.product.update({ name: `${tag} ${label}` });
      const established = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const lucky = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const unrated = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const tieA = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      const tieB = await makeProduct(t.sequelize, { price: 1000, stock: 100 });
      await name(established, 'established');
      await name(lucky, 'lucky');
      await name(unrated, 'unrated');
      await name(tieA, 'tieA');
      await name(tieB, 'tieB');
      for (const rating of [5, 5, 4]) await review(await bought({ shop: established }), { rating }); // 4.67 x3
      await review(await bought({ shop: lucky }), { rating: 5 }); // 5.00 x1
      await review(await bought({ shop: tieA }), { rating: 3 });
      await review(await bought({ shop: tieB }), { rating: 3 });

      const list = async (q: string) => {
        const res = await http().get(`/api/v1/products?search=${tag}&limit=50&${q}`);
        expect(res.status).toBe(200);
        const rows = res.body.data?.data ?? res.body.data?.items ?? res.body.data;
        return (Array.isArray(rows) ? rows : []).map((p: any) => p.name.replace(`${tag} `, ''));
      };
      const top = await list('sortBy=rating&sortOrder=DESC');
      expect(top.slice(0, 2)).toEqual(['established', 'lucky']);
      expect(top[top.length - 1]).toBe('unrated');
      // Equal ratings and counts: newest first, the same every time
      expect(top.slice(2, 4)).toEqual(['tieB', 'tieA']);
      expect(await list('sortBy=rating&sortOrder=DESC')).toEqual(top);

      expect((await list('minRating=4')).sort()).toEqual(['established', 'lucky']);
      expect(await list('minRating=1')).not.toContain('unrated');
      expect((await list('minRating=5'))).toEqual(['lucky']);
    });
  });
});
