import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeMember, makeProduct } from './fixtures';

/**
 * Sections as collections: vendor management (details, order, products in
 * them), ownership across businesses and stores, card labels, the public
 * section list and page, and the storefront's visibility rules.
 */
describe('product sections and collections', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  let n = 0;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  /** Another published product in the same store. */
  const another = async (shop: any, extra: Record<string, unknown> = {}) => {
    const u = `${Date.now()}-${++n}`;
    const product = await m().ProductModel.create(
      {
        name: `Extra ${u}`,
        slug: `extra-${u}`,
        store_id: shop.store.id,
        vendor_id: shop.vendor.id,
        status: 'published',
        product_type: 'simple',
        is_active: true,
        ...extra,
      },
      { validate: false },
    );
    const variant = await m().ProductVariantModel.create(
      {
        product_id: product.id,
        vendor_id: shop.vendor.id,
        store_id: shop.store.id,
        sku: `X-${u}`,
        price: 5000,
        weight: 1,
      },
      { validate: false },
    );
    await m().InventoryModel.create(
      {
        variant_id: variant.id,
        store_id: shop.store.id,
        stock_quantity: 5,
        reserved_quantity: 0,
      },
      { validate: false },
    );
    return product;
  };
  const as = async (email: string) => {
    const token = await login(t.app, email);
    return <T extends request.Test>(req: T) =>
      req.set('Authorization', `Bearer ${token}`);
  };
  const base = (shop: any) =>
    `/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/sections`;
  const create = async (
    shop: any,
    auth: any,
    body: Record<string, unknown>,
  ) => {
    const res = await auth(http().post(base(shop)).send(body));
    expect(res.status).toBe(201);
    return res.body.data;
  };
  const ids = (res: any) => (res.body.data as any[]).map((p) => p.id);

  it('creates a section with a clean, unique link and the visibility settings', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const a = await create(shop, owner, {
      name: 'New Arrivals!',
      description: 'Just in',
      show_on_cards: true,
    });
    expect(a).toMatchObject({
      slug: 'new-arrivals',
      is_active: true,
      show_on_cards: true,
      show_on_storefront: true,
    });
    const b = await create(shop, owner, { name: 'New arrivals' });
    expect(b.slug).toBe('new-arrivals-2');
    expect(b.sort_order).toBeGreaterThan(a.sort_order);

    const clash = await owner(
      http().post(base(shop)).send({ name: 'Other', slug: 'new-arrivals' }),
    );
    expect(clash.status).toBe(409);
    const bad = await owner(
      http().post(base(shop)).send({ name: 'Other', slug: 'Not A Slug' }),
    );
    expect(bad.status).toBe(400);
    const empty = await owner(http().post(base(shop)).send({ name: '   ' }));
    expect(empty.status).toBe(400);

    const edit = await owner(
      http()
        .patch(`${base(shop)}/${a.id}`)
        .send({ is_active: false, show_on_storefront: false, description: '' }),
    );
    expect(edit.status).toBe(200);
    expect(edit.body.data).toMatchObject({
      is_active: false,
      show_on_storefront: false,
      description: null,
      slug: 'new-arrivals',
    });
  });

  it('adds, orders and removes products; a product can be in several sections; products are never changed', async () => {
    const shop = await makeProduct(t.sequelize);
    const p2 = await another(shop);
    const p3 = await another(shop);
    const owner = await as(shop.owner.email);
    const best = await create(shop, owner, { name: 'Best Sellers' });
    const deals = await create(shop, owner, { name: 'Deals' });

    const add = await owner(
      http()
        .post(`${base(shop)}/${best.id}/products`)
        .send({ product_ids: [p3.id, shop.product.id, p2.id] }),
    );
    expect(add.status).toBe(201);
    expect(add.body.data).toEqual({
      added: [p3.id, shop.product.id, p2.id],
      already_in: [],
    });
    const again = await owner(
      http()
        .post(`${base(shop)}/${best.id}/products`)
        .send({ product_ids: [p2.id] }),
    );
    expect(again.body.data).toEqual({ added: [], already_in: [p2.id] });
    await owner(
      http()
        .post(`${base(shop)}/${deals.id}/products`)
        .send({ product_ids: [p2.id] }),
    );
    expect(
      await m().SectionProductModel.count({ where: { product_id: p2.id } }),
    ).toBe(2);
    expect(
      await m().SectionProductModel.count({
        where: { section_id: best.id, product_id: p2.id },
      }),
    ).toBe(1);

    const list = await owner(http().get(`${base(shop)}/${best.id}/products`));
    expect(ids(list)).toEqual([p3.id, shop.product.id, p2.id]);
    expect(list.body.data[0]).toMatchObject({
      is_public: true,
      is_main: false,
    });

    const order = await owner(
      http()
        .put(`${base(shop)}/${best.id}/products/order`)
        .send({ product_ids: [p2.id, p3.id, shop.product.id] }),
    );
    expect(order.status).toBe(200);
    expect(
      ids(await owner(http().get(`${base(shop)}/${best.id}/products`))),
    ).toEqual([p2.id, p3.id, shop.product.id]);
    const partial = await owner(
      http()
        .put(`${base(shop)}/${best.id}/products/order`)
        .send({ product_ids: [p2.id] }),
    );
    expect(partial.status).toBe(400);

    const out = await owner(
      http()
        .post(`${base(shop)}/${best.id}/products/remove`)
        .send({ product_ids: [p3.id] }),
    );
    expect(out.body.data).toEqual({ removed: 1 });
    const still = await m().ProductModel.findByPk(p3.id);
    expect(still).toMatchObject({ status: 'published', is_active: true });

    const counts = await owner(http().get(base(shop)));
    const row = (counts.body.data as any[]).find((s) => s.id === best.id);
    expect(row).toMatchObject({ product_count: 2, public_product_count: 2 });
  });

  it("keeps a product's main section among its sections, and won't take it out", async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const bags = await create(shop, owner, { name: 'Bags' });
    await m().ProductModel.update(
      { section_id: bags.id },
      { where: { id: shop.product.id }, individualHooks: false },
    );
    expect(
      await m().SectionProductModel.count({
        where: { section_id: bags.id, product_id: shop.product.id },
      }),
    ).toBe(1);

    const refused = await owner(
      http()
        .post(`${base(shop)}/${bags.id}/products/remove`)
        .send({ product_ids: [shop.product.id] }),
    );
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/main section/);
    // And the section itself can't go while it is a main section (as before).
    expect(
      (await owner(http().delete(`${base(shop)}/${bags.id}`))).status,
    ).toBe(409);
  });

  it('deleting a section removes its memberships, never its products', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const s = await create(shop, owner, { name: 'Seasonal' });
    await owner(
      http()
        .post(`${base(shop)}/${s.id}/products`)
        .send({ product_ids: [shop.product.id] }),
    );
    const del = await owner(http().delete(`${base(shop)}/${s.id}`));
    expect(del.status).toBe(200);
    expect(
      await m().SectionProductModel.count({ where: { section_id: s.id } }),
    ).toBe(0);
    expect(await m().ProductModel.findByPk(shop.product.id)).toBeTruthy();
  });

  it('uploads a cover image for the section', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const s = await create(shop, owner, { name: 'Covered' });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const res = await owner(
      http()
        .post(`${base(shop)}/${s.id}/cover`)
        .attach('cover', png, 'cover.png'),
    );
    expect(res.status).toBe(201);
    expect(res.body.data.cover).toMatch(/^http/);
    const notImage = await owner(
      http()
        .post(`${base(shop)}/${s.id}/cover`)
        .attach('cover', Buffer.from('hello'), 'x.png'),
    );
    expect(notImage.status).toBe(400);
  });

  it('orders the store sections: every section, once', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const a = await create(shop, owner, { name: 'A' });
    const b = await create(shop, owner, { name: 'B' });
    const c = await create(shop, owner, { name: 'C' });
    expect(
      (
        await owner(
          http()
            .put(`${base(shop)}/order`)
            .send({ section_ids: [c.id, a.id, b.id] }),
        )
      ).status,
    ).toBe(200);
    expect(ids(await owner(http().get(base(shop))))).toEqual([
      c.id,
      a.id,
      b.id,
    ]);
    expect(
      (
        await owner(
          http()
            .put(`${base(shop)}/order`)
            .send({ section_ids: [c.id, a.id] }),
        )
      ).status,
    ).toBe(400);
  });

  it("can't reach or fill another business's sections, nor add another business's or store's products", async () => {
    const mine = await makeProduct(t.sequelize);
    const theirs = await makeProduct(t.sequelize);
    const owner = await as(mine.owner.email);
    const theirOwner = await as(theirs.owner.email);
    const mySection = await create(mine, owner, { name: 'Mine' });
    const theirSection = await create(theirs, theirOwner, { name: 'Theirs' });

    // Their store under my business id: the guard refuses it.
    const crossStore = `/api/v1/vendors/${mine.vendor.id}/stores/${theirs.store.id}/sections`;
    expect(
      (await owner(http().get(`${crossStore}/${theirSection.id}`))).status,
    ).toBe(404);
    expect(
      (
        await owner(
          http()
            .post(`${crossStore}/${theirSection.id}/products`)
            .send({ product_ids: [mine.product.id] }),
        )
      ).status,
    ).toBe(404);
    // Their business id: not a member.
    expect((await owner(http().get(base(theirs)))).status).toBe(404);
    // My section, their product: nothing added.
    const foreign = await owner(
      http()
        .post(`${base(mine)}/${mySection.id}/products`)
        .send({ product_ids: [mine.product.id, theirs.product.id] }),
    );
    expect(foreign.status).toBe(400);
    expect(
      await m().SectionProductModel.count({
        where: { section_id: mySection.id },
      }),
    ).toBe(0);
    // Their section id through my store: 404.
    expect(
      (
        await owner(
          http()
            .patch(`${base(mine)}/${theirSection.id}`)
            .send({ name: 'Hijack' }),
        )
      ).status,
    ).toBe(404);

    // Another store of my own business: products stay in their store's sections.
    const branch = await m().StoreModel.create(
      {
        vendor_id: mine.vendor.id,
        name: 'Branch',
        slug: `branch-${Date.now()}`,
        status: 'active',
      },
      { validate: false },
    );
    const branchProduct = await another({ ...mine, store: branch });
    const crossBranch = await owner(
      http()
        .post(`${base(mine)}/${mySection.id}/products`)
        .send({ product_ids: [branchProduct.id] }),
    );
    expect(crossBranch.status).toBe(400);
    // And the database refuses it whatever the code does.
    await expect(
      m().SectionProductModel.create({
        section_id: mySection.id,
        product_id: branchProduct.id,
      }),
    ).rejects.toThrow(/same store/);
  });

  it('needs section:create to manage sections and product:update to fill them; reading needs membership', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const s = await create(shop, owner, { name: 'Featured' });
    const reader = await makeMember(t.sequelize, shop.vendor.id, [
      'product:view',
    ]);
    const merch = await makeMember(t.sequelize, shop.vendor.id, [
      'product:update',
    ]);
    const asReader = await as(reader.email);
    const asMerch = await as(merch.email);

    expect(
      (await asReader(http().get(`${base(shop)}/${s.id}/products`))).status,
    ).toBe(200);
    expect(
      (
        await asReader(
          http()
            .patch(`${base(shop)}/${s.id}`)
            .send({ name: 'X' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await asReader(
          http()
            .post(`${base(shop)}/${s.id}/products`)
            .send({ product_ids: [shop.product.id] }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await asMerch(
          http()
            .post(`${base(shop)}/${s.id}/products`)
            .send({ product_ids: [shop.product.id] }),
        )
      ).status,
    ).toBe(201);
    expect((await asMerch(http().delete(`${base(shop)}/${s.id}`))).status).toBe(
      403,
    );
    expect((await http().get(base(shop))).status).toBe(401);
  });

  it('cards carry at most two labels, from active sections shown on cards, in section order', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const made = [];
    for (const [name, cards] of [
      ['Zeta', true],
      ['Alpha', true],
      ['Hidden', false],
      ['Third', true],
    ] as const) {
      const s = await create(shop, owner, { name, show_on_cards: cards });
      await owner(
        http()
          .post(`${base(shop)}/${s.id}/products`)
          .send({ product_ids: [shop.product.id] }),
      );
      made.push(s);
    }
    const [zeta, alpha, , third] = made;
    // Order: Third, Alpha, Zeta (Hidden doesn't show on cards)
    await owner(
      http()
        .put(`${base(shop)}/order`)
        .send({ section_ids: [third.id, alpha.id, made[2].id, zeta.id] }),
    );

    const card = async () => {
      const res = await http().get(
        `/api/v1/products?vendorId=${shop.vendor.id}&limit=10`,
      );
      return res.body.data.find((p: any) => p.id === shop.product.id);
    };
    expect((await card()).sections.map((s: any) => s.name)).toEqual([
      'Third',
      'Alpha',
    ]);
    expect((await card()).sections[0].path).toBe(
      `/vendor/${shop.vendor.slug}/sections/third`,
    );

    await owner(
      http()
        .patch(`${base(shop)}/${third.id}`)
        .send({ is_active: false }),
    );
    expect((await card()).sections.map((s: any) => s.name)).toEqual([
      'Alpha',
      'Zeta',
    ]);
    await owner(
      http()
        .patch(`${base(shop)}/${alpha.id}`)
        .send({ show_on_cards: false }),
    );
    await owner(
      http()
        .patch(`${base(shop)}/${zeta.id}`)
        .send({ show_on_cards: false }),
    );
    expect((await card()).sections).toEqual([]);
  });

  it('public: lists non-empty storefront sections with their first products, in order; a section page by its link', async () => {
    const shop = await makeProduct(t.sequelize);
    const p2 = await another(shop);
    const draft = await another(shop, { status: 'draft' });
    const owner = await as(shop.owner.email);
    const arrivals = await create(shop, owner, {
      name: 'New Arrivals',
      description: 'Fresh in',
    });
    const empty = await create(shop, owner, { name: 'Empty' });
    const offStore = await create(shop, owner, {
      name: 'Cards only',
      show_on_storefront: false,
    });
    const off = await create(shop, owner, { name: 'Archived' });
    await owner(
      http()
        .post(`${base(shop)}/${arrivals.id}/products`)
        .send({ product_ids: [p2.id, draft.id, shop.product.id] }),
    );
    for (const s of [offStore, off])
      await owner(
        http()
          .post(`${base(shop)}/${s.id}/products`)
          .send({ product_ids: [p2.id] }),
      );
    await owner(
      http()
        .patch(`${base(shop)}/${off.id}`)
        .send({ is_active: false }),
    );

    const list = await http().get(
      `/api/v1/vendors/${shop.vendor.id}/sections?preview=5`,
    );
    expect(list.status).toBe(200);
    const sections = list.body.data.items;
    expect(sections.map((s: any) => s.slug)).toEqual(['new-arrivals']);
    expect(sections[0]).toMatchObject({
      product_count: 2,
      description: 'Fresh in',
      path: `/vendor/${shop.vendor.slug}/sections/new-arrivals`,
    });
    // In the vendor's order, without the draft.
    expect(sections[0].products.map((p: any) => p.id)).toEqual([
      p2.id,
      shop.product.id,
    ]);
    expect(empty.id).toBeTruthy();

    const page = await http().get(
      `/api/v1/vendors/${shop.vendor.id}/sections/new-arrivals`,
    );
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({
      id: arrivals.id,
      name: 'New Arrivals',
      store: { id: shop.store.id },
    });
    for (const slug of ['archived', 'cards-only', 'nope', 'NOT_A_SLUG']) {
      expect(
        (await http().get(`/api/v1/vendors/${shop.vendor.id}/sections/${slug}`))
          .status,
      ).toBe(404);
    }

    // The section's products, paged, in its order.
    const products = await http().get(
      `/api/v1/products?sectionId=${arrivals.id}&sortBy=section&limit=1&page=2`,
    );
    expect(products.body.data.map((p: any) => p.id)).toEqual([shop.product.id]);
    expect(products.body.meta.pagination.totalItems).toBe(2);
    // An archived section lists nothing.
    expect(
      (await http().get(`/api/v1/products?sectionId=${off.id}`)).body.data,
    ).toEqual([]);

    // A business that isn't selling has no public sections.
    await m().VendorModel.update(
      { status: 'suspended' },
      { where: { id: shop.vendor.id } },
    );
    expect(
      (await http().get(`/api/v1/vendors/${shop.vendor.id}/sections`)).status,
    ).toBe(404);
    expect(
      (
        await http().get(
          `/api/v1/vendors/${shop.vendor.id}/sections/new-arrivals`,
        )
      ).status,
    ).toBe(404);
  });

  it('two stores with the same section link: ?store= picks one, and links carry it', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const branch = await m().StoreModel.create(
      {
        vendor_id: shop.vendor.id,
        name: 'Branch',
        slug: `branch-${Date.now()}`,
        status: 'active',
      },
      { validate: false },
    );
    const branchShop = { ...shop, store: branch };
    const branchProduct = await another(branchShop);
    const a = await create(shop, owner, { name: 'Deals', show_on_cards: true });
    const b = await create(branchShop, owner, {
      name: 'Deals',
      show_on_cards: true,
    });
    expect(b.slug).toBe('deals');
    await owner(
      http()
        .post(`${base(shop)}/${a.id}/products`)
        .send({ product_ids: [shop.product.id] }),
    );
    await owner(
      http()
        .post(`${base(branchShop)}/${b.id}/products`)
        .send({ product_ids: [branchProduct.id] }),
    );

    const first = await http().get(
      `/api/v1/vendors/${shop.vendor.id}/sections/deals`,
    );
    expect(first.body.data.id).toBe(a.id);
    const picked = await http().get(
      `/api/v1/vendors/${shop.vendor.id}/sections/deals?store=${branch.slug}`,
    );
    expect(picked.body.data.id).toBe(b.id);
    expect(picked.body.data.path).toBe(
      `/vendor/${shop.vendor.slug}/sections/deals?store=${branch.slug}`,
    );
    const cards = await http().get(
      `/api/v1/products?vendorId=${shop.vendor.id}&limit=10`,
    );
    const card = cards.body.data.find((p: any) => p.id === branchProduct.id);
    expect(card.sections[0].path).toBe(
      `/vendor/${shop.vendor.slug}/sections/deals?store=${branch.slug}`,
    );
  });
});
