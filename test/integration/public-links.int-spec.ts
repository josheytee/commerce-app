import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCategory, makeCustomer, makeProduct, makeService } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { StoreService } from 'src/modules/vendor/store/store.service';
import { claimSlug, toSlug } from 'src/modules/public-links/public-slug';

describe('permanent public links', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const as = (token: string) => (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);
  /** Creates a product the way a vendor does: a draft, a photo, then publish (unless a draft is asked for). */
  const createProduct = async (
    token: string,
    vendorId: number,
    storeId: number,
    body: Record<string, unknown>,
  ) => {
    const { status = 'published', ...rest } = body;
    const res = await as(token)(http().post(`/api/v1/vendors/${vendorId}/products`)).send({
      status: 'draft',
      store_id: storeId,
      base_price: 5000,
      variants: [
        {
          variant_name: 'One',
          sku: `SKU-${randomUUID().slice(0, 8)}`,
          price: 5000,
          inventory: { stock_quantity: 3 },
        },
      ],
      ...rest,
    });
    if (res.status === 201 && status === 'published') {
      const id = res.body.data.id;
      await (t.sequelize.models as any).MediaModel.create(
        { url: `https://cdn.test/${id}.jpg`, type: 'product_image', entity_type: 'product', entity_id: id, is_primary: true, sort_order: 0 },
        { validate: false },
      );
      const published = await as(token)(http().post(`/api/v1/vendors/${vendorId}/products/${id}/publish`));
      expect(published.status).toBe(200);
    }
    return res;
  };

  it('makes clean slugs', () => {
    expect(toSlug("Àdùnní's Kitchen & Bar!")).toBe('adunnis-kitchen-bar');
    expect(toSlug('  --  ')).toBe('');
    expect(toSlug('x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });

  describe('products', () => {
    it('get a unique slug made from the name, across every store', async () => {
      const a = await makeProduct(t.sequelize);
      const b = await makeProduct(t.sequelize);
      const name = `Ankara Dress ${randomUUID().slice(0, 6)}`;
      const base = toSlug(name);

      const first = await createProduct(
        await login(t.app, a.owner.email),
        a.vendor.id,
        a.store.id,
        { name },
      );
      expect(first.status).toBe(201);
      expect(first.body.data.slug).toBe(base);

      // Another business, same name, even asking for the same slug: still unique
      const second = await createProduct(
        await login(t.app, b.owner.email),
        b.vendor.id,
        b.store.id,
        { name, slug: base },
      );
      expect(second.status).toBe(201);
      expect(second.body.data.slug).toBe(`${base}-2`);

      const page = await http().get(`/api/products/slug/${base}-2`);
      expect(page.status).toBe(200);
      expect(page.body.data).toMatchObject({
        id: second.body.data.id,
        canonical_path: `/product/${base}-2`,
      });
    });

    it('keep old links working after a rename, until another product takes the old slug', async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const old = shop.product.slug;
      const renamed = `renamed-${randomUUID().slice(0, 6)}`;

      const res = await as(token)(
        http().patch(
          `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`,
        ),
      ).send({ slug: renamed });
      expect(res.status).toBe(200);
      expect(res.body.data.slug).toBe(renamed);

      // The old slug finds the product; its current slug tells the storefront where to redirect
      const viaOld = await http().get(`/api/products/slug/${old}`);
      expect(viaOld.status).toBe(200);
      expect(viaOld.body.data).toMatchObject({
        id: shop.product.id,
        slug: renamed,
        canonical_path: `/product/${renamed}`,
      });

      // Renaming back clears the redirect for the slug in use
      const back = await as(token)(
        http().patch(
          `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`,
        ),
      ).send({ slug: old });
      expect(back.body.data.slug).toBe(old);
      expect(
        await m().ProductModel.sequelize.query(
          `SELECT 1 FROM slug_redirects WHERE resource_type='product' AND old_slug='${old}'`,
          { plain: true },
        ),
      ).toBeNull();

      // A new product may take a released slug: then the old link opens it
      await as(token)(
        http().patch(
          `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`,
        ),
      ).send({ slug: renamed });
      const other = await makeProduct(t.sequelize);
      const taken = await createProduct(
        await login(t.app, other.owner.email),
        other.vendor.id,
        other.store.id,
        { name: 'Taker', slug: old },
      );
      expect(taken.body.data.slug).toBe(old);
      expect((await http().get(`/api/products/slug/${old}`)).body.data.id).toBe(
        taken.body.data.id,
      );
    });

    it('a deleted product frees its slug; services live under /service/', async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.product.destroy();
      expect(await claimSlug('product', shop.product.slug, 'x')).toBe(
        shop.product.slug,
      );

      const svc = await makeService(t.sequelize);
      const res = await http().get(`/api/products/slug/${svc.product.slug}`);
      expect(res.status).toBe(200);
      expect(res.body.data.canonical_path).toBe(`/service/${svc.product.slug}`);
    });

    it("show the vendor their link and why it isn't public yet", async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const draft = await createProduct(token, shop.vendor.id, shop.store.id, {
        name: 'Draft thing',
        status: 'draft',
      });

      const list = await as(token)(
        http().get(`/api/v1/vendors/${shop.vendor.id}/products?limit=50`),
      );
      const byId = (id: number) =>
        list.body.data.find((p: any) => p.id === id).public_link;
      expect(byId(shop.product.id)).toEqual({
        path: `/product/${shop.product.slug}`,
        is_public: true,
        reason: null,
      });
      expect(byId(draft.body.data.id)).toMatchObject({
        is_public: false,
        reason: expect.stringContaining('draft'),
      });

      await shop.vendor.update({ status: 'pending' });
      const one = await as(token)(
        http().get(
          `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`,
        ),
      );
      expect(one.body.data.public_link).toMatchObject({
        is_public: false,
        reason: expect.stringContaining('verification'),
      });

      await shop.vendor.update({ status: 'active' });
      await shop.product.update({ removed_at: new Date() });
      const removed = await as(token)(
        http().get(
          `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}`,
        ),
      );
      expect(removed.body.data.public_link.reason).toContain('took it down');
    });
  });

  describe('businesses and stores', () => {
    it('onboarding makes a unique slug from the business name', async () => {
      const name = `Mama Put ${randomUUID().slice(0, 6)}`;
      const slugs: string[] = [];
      for (let i = 0; i < 2; i++) {
        const { user } = await makeCustomer(t.sequelize);
        const res = await as(await login(t.app, user.email))(
          http().post('/api/v1/vendors'),
        ).send({
          business_name: name,
          slug: '',
          business_phone: '+2348031112222',
          category_id: (await makeCategory(t.sequelize)).id,
        });
        expect(res.status).toBe(201);
        slugs.push(res.body.data.slug);
      }
      expect(slugs).toEqual([toSlug(name), `${toSlug(name)}-2`]);
    });

    it('a renamed business keeps its old link; the profile carries its link and status', async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const old = shop.vendor.slug;
      const next = `new-name-${randomUUID().slice(0, 6)}`;

      const res = await as(token)(
        http().patch(`/api/v1/vendors/${shop.vendor.id}`),
      ).send({ slug: next });
      expect(res.status).toBe(200);
      const viaOld = await http().get(`/api/vendors/slug/${old}`);
      expect(viaOld.status).toBe(200);
      expect(viaOld.body.data).toMatchObject({
        id: shop.vendor.id,
        slug: next,
        canonical_path: `/vendor/${next}`,
      });

      const profile = await as(token)(
        http().get(`/api/v1/vendors/${shop.vendor.id}/profile`),
      );
      expect(profile.body.data.public_link).toEqual({
        path: `/vendor/${next}`,
        is_public: true,
        reason: null,
      });

      // The admin's business switcher gets the same link
      const mine = await as(token)(http().get('/api/v1/auth/profile/vendors'));
      expect(mine.body.data.find((v: any) => v.id === shop.vendor.id).public_link).toEqual({
        path: `/vendor/${next}`,
        is_public: true,
        reason: null,
      });
    });

    it('lets an owner pick a shop link: cleaned, refused when taken (with a free one), never another shop\'s old link', async () => {
      const a = await makeProduct(t.sequelize);
      const b = await makeProduct(t.sequelize);
      const tokenA = await login(t.app, a.owner.email);
      const tokenB = await login(t.app, b.owner.email);
      const check = (token: string, vendorId: number, slug: string) =>
        as(token)(http().get(`/api/v1/vendors/${vendorId}/slug-check`).query({ slug }));
      const u = randomUUID().slice(0, 6);

      // Cleaned as they type; its own link is "current"
      expect((await check(tokenB, b.vendor.id, `Bisi's Shop ${u}!`)).body.data).toEqual({
        slug: `bisis-shop-${u}`, available: true, is_current: false, reason: null, suggestion: null,
      });
      expect((await check(tokenB, b.vendor.id, b.vendor.slug)).body.data).toMatchObject({ available: true, is_current: true });
      expect((await check(tokenB, b.vendor.id, 'ab')).body.data).toMatchObject({ available: false, reason: 'Use at least 3 letters or numbers.' });
      expect((await check(tokenB, b.vendor.id, '2024')).body.data).toMatchObject({ available: false, reason: 'Include at least one letter.' });

      // Another shop's link: refused, with a free one
      const taken = (await check(tokenB, b.vendor.id, a.vendor.slug)).body.data;
      expect(taken).toMatchObject({ slug: a.vendor.slug, available: false, reason: 'Another business uses this link.' });
      expect(taken.suggestion).toMatch(new RegExp(`^${a.vendor.slug}-[0-9]+$`));
      const clash = await as(tokenB)(http().patch(`/api/v1/vendors/${b.vendor.id}`)).send({ slug: a.vendor.slug });
      expect(clash.status).toBe(409);
      expect(clash.body.errors[0]).toMatchObject({ field: 'slug', suggestion: taken.suggestion });
      const short = await as(tokenB)(http().patch(`/api/v1/vendors/${b.vendor.id}`)).send({ slug: '!!' });
      expect(short.status).toBe(400);
      expect((await m().VendorModel.findByPk(b.vendor.id)).slug).toBe(b.vendor.slug);

      // A moves to a new link: its old one still leads to A, so B can't have it
      const oldA = a.vendor.slug;
      const moved = await as(tokenA)(http().patch(`/api/v1/vendors/${a.vendor.id}`)).send({ slug: `A New Home ${u}` });
      expect(moved.status).toBe(200);
      expect(moved.body.data.slug).toBe(`a-new-home-${u}`);
      expect((await check(tokenB, b.vendor.id, oldA)).body.data).toMatchObject({ available: false });
      expect((await http().get(`/api/vendors/slug/${oldA}`)).body.data.id).toBe(a.vendor.id);
      // ...but A may go back to it
      expect((await check(tokenA, a.vendor.id, oldA)).body.data).toMatchObject({ available: true, is_current: false });

      // Only members may ask
      expect((await check(tokenB, a.vendor.id, 'anything')).status).toBe(404);
    });

    it('stores get clean slugs, keep old ones, and link into the shop', async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      // (The HTTP route also needs an address; the slug is made in the service)
      const store = await t.app
        .get(StoreService)
        .create({ name: 'Lekki Branch', vendor_id: shop.vendor.id, status: 'active' } as any);
      const created = { body: { data: store.toJSON() as any } };
      expect(created.body.data.slug).toMatch(/^lekki-branch(-\d+)?$/);

      const renamed = await as(token)(
        http().patch(
          `/api/v1/vendors/${shop.vendor.id}/stores/${created.body.data.id}`,
        ),
      ).send({ slug: `ikoyi-${shop.vendor.id}` });
      expect(renamed.body.data.slug).toBe(`ikoyi-${shop.vendor.id}`);
      const history = await t.sequelize.query(
        `SELECT resource_id FROM slug_redirects WHERE resource_type='store' AND old_slug=:s`,
        {
          replacements: { s: created.body.data.slug },
          plain: true,
        },
      );
      expect(history).toMatchObject({ resource_id: created.body.data.id });

      const stores = await as(token)(
        http().get(`/api/v1/vendors/${shop.vendor.id}/stores`),
      );
      const link = stores.body.data.find(
        (s: any) => s.id === created.body.data.id,
      ).public_link;
      expect(link).toEqual({
        path: `/vendor/${shop.vendor.slug}?store=ikoyi-${shop.vendor.id}`,
        is_public: true,
        reason: null,
      });
    });
  });

  describe('share and visit counts', () => {
    const count = async (where: string) =>
      Number(
        (
          (await t.sequelize.query(
            `SELECT count(*) AS n FROM link_events WHERE ${where}`,
            { plain: true },
          )) as any
        ).n,
      );

    it('records shares and visits without personal data', async () => {
      const shop = await makeProduct(t.sequelize);
      const share = await http().post('/api/link-events').send({
        event: 'share',
        resource_type: 'product',
        resource_id: shop.product.id,
        platform: 'whatsapp',
      });
      expect(share.status).toBe(204);
      const visit = await http().post('/api/link-events').send({
        event: 'visit',
        resource_type: 'vendor',
        resource_id: shop.vendor.id,
        referrer_host: 'L.Instagram.com',
        utm_source: 'instagram',
        utm_campaign: 'bio link',
      });
      expect(visit.status).toBe(204);

      const rows = (await t.sequelize.query(
        `SELECT * FROM link_events WHERE vendor_id = ${shop.vendor.id} ORDER BY id`,
      )) as any[];
      expect(rows[0]).toHaveLength(2);
      expect(rows[0][0]).toMatchObject({
        event: 'share',
        platform: 'whatsapp',
        referrer_host: null,
      });
      expect(rows[0][1]).toMatchObject({
        event: 'visit',
        platform: null,
        referrer_host: 'l.instagram.com',
        utm_campaign: 'bio link',
      });
      expect(Object.keys(rows[0][0])).not.toEqual(
        expect.arrayContaining(['user_id', 'ip_address', 'user_agent']),
      );
    });

    it('rejects bad input and ignores unknown resources', async () => {
      const shop = await makeProduct(t.sequelize);
      const bad = [
        {
          event: 'like',
          resource_type: 'product',
          resource_id: shop.product.id,
        },
        { event: 'share', resource_type: 'order', resource_id: 1 },
        {
          event: 'share',
          resource_type: 'product',
          resource_id: shop.product.id,
          platform: 'myspace',
        },
        {
          event: 'visit',
          resource_type: 'product',
          resource_id: shop.product.id,
          referrer_host: 'https://evil.test/<x>',
        },
        {
          event: 'visit',
          resource_type: 'product',
          resource_id: shop.product.id,
          utm_source: '<script>',
        },
      ];
      for (const body of bad)
        expect((await http().post('/api/link-events').send(body)).status).toBe(
          400,
        );
      const before = await count('true');
      expect(
        (
          await http().post('/api/link-events').send({
            event: 'share',
            resource_type: 'product',
            resource_id: 99999999,
          })
        ).status,
      ).toBe(204);
      expect(await count('true')).toBe(before);
    });

    it('keeps UTM tags on the checkout', async () => {
      const shop = await makeProduct(t.sequelize);
      const buyer = await makeCustomer(t.sequelize);
      await t.app.get(CartService).addToCart(buyer.customer.id, {
        product_id: shop.product.id,
        product_variant_id: shop.variant.id,
        store_id: shop.store.id,
        quantity: 1,
      } as any);
      const token = await login(t.app, buyer.user.email);
      const res = await as(token)(
        http().post('/api/v1/orders/checkout/from-cart'),
      ).send({
        idempotency_key: randomUUID(),
        shipping_address_id: buyer.address.id,
        attribution: {
          utm_source: 'whatsapp',
          utm_medium: 'share',
          utm_campaign: 'xmas',
        },
      });
      expect(res.status).toBe(201);
      const session = await m().CheckoutSessionModel.findByPk(
        res.body.data.checkout_session.id,
      );
      expect(session.metadata).toMatchObject({
        utm_source: 'whatsapp',
        utm_medium: 'share',
        utm_campaign: 'xmas',
      });

      const bad = await as(token)(
        http().post('/api/v1/orders/checkout/from-cart'),
      ).send({
        idempotency_key: randomUUID(),
        shipping_address_id: buyer.address.id,
        attribution: { utm_source: '<x>' },
      });
      expect(bad.status).toBe(400);
    });
  });
});
