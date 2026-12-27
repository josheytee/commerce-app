import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeMember, makeProduct } from './fixtures';

/**
 * Storefront design: draft, publish, versions and restore; checked settings;
 * images that must be the business's own; permissions; the public API only
 * ever returns the published design.
 */
describe('storefront design', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const as = async (email: string) => {
    const token = await login(t.app, email);
    return <T extends request.Test>(req: T) =>
      req.set('Authorization', `Bearer ${token}`);
  };
  const base = (shop: any) => `/api/v1/vendors/${shop.vendor.id}/design`;
  const pub = (shop: any) =>
    `/api/v1/vendors/${shop.vendor.id}/storefront-design`;

  it('starts from today’s look, and customers see nothing new until Publish', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);

    const start = await owner(http().get(base(shop)));
    expect(start.status).toBe(200);
    expect(start.body.data).toMatchObject({
      published: null,
      published_version: 0,
      has_unpublished_changes: true,
    });
    expect(start.body.data.draft.preset).toBe('modern');
    expect((await http().get(pub(shop))).body.data).toEqual({
      design: null,
      version: 0,
      published_at: null,
      primary_domain: null,
    });

    const save = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({
          settings: {
            preset: 'luxury',
            colors: { primary: '#7c2d12' },
            seo: { title: 'Ada’s Atelier' },
          },
        }),
    );
    expect(save.status).toBe(200);
    expect(save.body.data.draft_design.colors.primary).toBe('#7c2d12');
    expect(save.body.data.draft_design.typography.heading).toBe(
      'cormorant_garamond',
    );
    // The draft is private
    expect((await http().get(pub(shop))).body.data.design).toBeNull();

    const live = await owner(http().post(`${base(shop)}/publish`));
    expect(live.status).toBe(200);
    expect(live.body.data).toMatchObject({
      published_version: 1,
      has_unpublished_changes: false,
    });
    const seen = (await http().get(pub(shop))).body.data;
    expect(seen.version).toBe(1);
    expect(seen.design).toMatchObject({
      preset: 'luxury',
      colors: { primary: '#7c2d12' },
      seo: { title: 'Ada’s Atelier' },
    });
    expect(seen.design.derived.on_primary).toBe('#ffffff');

    // Further edits stay private until published again
    await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({ settings: { preset: 'minimal' } }),
    );
    expect((await http().get(pub(shop))).body.data.design.preset).toBe(
      'luxury',
    );
    const again = await owner(http().post(`${base(shop)}/publish`));
    expect(again.body.data.published_version).toBe(2);
    const same = await owner(http().post(`${base(shop)}/publish`));
    expect(same.status).toBe(409);
  });

  it('refuses invalid settings with a message per field, and unreadable colours', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const res = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({
          settings: {
            preset: 'neon',
            colors: { text: '#eeeeee' },
            homepage: {
              blocks: [
                { type: 'iframe' },
                {
                  type: 'hero',
                  button: { label: 'Go', target: 'https://evil.example' },
                },
              ],
            },
          },
        }),
    );
    expect(res.status).toBe(400);
    const fields = res.body.errors.map((e: any) => e.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'preset',
        'homepage.blocks[0].type',
        'homepage.blocks[1].button.target',
        'colors.text',
      ]),
    );
    expect(
      (
        await owner(
          http()
            .put(`${base(shop)}/draft`)
            .send({ settings: 'x' }),
        )
      ).status,
    ).toBe(400);
    // Nothing was saved
    expect(
      (await owner(http().get(base(shop)))).body.data.draft_updated_at,
    ).toBeNull();
  });

  it('uses only images uploaded by this business', async () => {
    const shop = await makeProduct(t.sequelize);
    const other = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const otherOwner = await as(other.owner.email);

    const up = await owner(
      http()
        .post(`${base(shop)}/images`)
        .attach('image', png, 'hero.png'),
    );
    expect(up.status).toBe(201);
    expect(up.body.data.url).toMatch(/^http/);
    const theirs = (
      await otherOwner(
        http()
          .post(`${base(other)}/images`)
          .attach('image', png, 'x.png'),
      )
    ).body.data.url;
    expect(
      (
        await owner(
          http()
            .post(`${base(shop)}/images`)
            .attach('image', Buffer.from('hi'), 'x.png'),
        )
      ).status,
    ).toBe(400);

    const ok = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({
          settings: {
            brand: { favicon: up.body.data.url },
            homepage: { blocks: [{ type: 'hero', image: up.body.data.url }] },
          },
        }),
    );
    expect(ok.status).toBe(200);
    const stolen = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({
          settings: { homepage: { blocks: [{ type: 'hero', image: theirs }] } },
        }),
    );
    expect(stolen.status).toBe(400);
    expect(stolen.body.errors[0].field).toBe('homepage.blocks[0].image');
    const outside = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({
          settings: { seo: { share_image: 'https://evil.example/x.png' } },
        }),
    );
    expect(outside.status).toBe(400);
  });

  it('keeps every published version and restores one into the draft', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const publish = async (settings: object) => {
      expect(
        (
          await owner(
            http()
              .put(`${base(shop)}/draft`)
              .send({ settings }),
          )
        ).status,
      ).toBe(200);
      expect((await owner(http().post(`${base(shop)}/publish`))).status).toBe(
        200,
      );
    };
    await publish({ preset: 'editorial', footer: { about: 'First' } });
    await publish({ preset: 'bold', footer: { about: 'Second' } });

    const list = await owner(http().get(`${base(shop)}/versions`));
    expect(
      list.body.data.map((v: any) => [v.version, v.preset, v.is_live]),
    ).toEqual([
      [2, 'bold', true],
      [1, 'editorial', false],
    ]);

    const back = await owner(http().post(`${base(shop)}/versions/1/restore`));
    expect(back.status).toBe(200);
    expect(back.body.data.draft).toMatchObject({
      preset: 'editorial',
      footer: { about: 'First' },
    });
    expect(back.body.data.has_unpublished_changes).toBe(true);
    // Restoring doesn't publish
    expect((await http().get(pub(shop))).body.data.design.preset).toBe('bold');
    await owner(http().post(`${base(shop)}/publish`));
    const now = (await owner(http().get(`${base(shop)}/versions`))).body
      .data[0];
    expect(now).toMatchObject({
      version: 3,
      preset: 'editorial',
      restored_from: 1,
      is_live: true,
    });
    expect(
      (await owner(http().post(`${base(shop)}/versions/99/restore`))).status,
    ).toBe(404);
  });

  it('refuses a save over someone else’s newer save', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const first = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({ settings: { preset: 'minimal' } }),
    );
    const loadedAt = first.body.data.draft_updated_at;
    await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({ settings: { preset: 'bold' }, base_updated_at: loadedAt }),
    );
    const stale = await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({ settings: { preset: 'natural' }, base_updated_at: loadedAt }),
    );
    expect(stale.status).toBe(409);
    expect((await owner(http().get(base(shop)))).body.data.draft.preset).toBe(
      'bold',
    );
  });

  it('members read; editing needs store:update; other businesses and strangers are refused', async () => {
    const shop = await makeProduct(t.sequelize);
    const other = await makeProduct(t.sequelize);
    const reader = await as(
      (await makeMember(t.sequelize, shop.vendor.id, ['product:view'])).email,
    );
    const editor = await as(
      (await makeMember(t.sequelize, shop.vendor.id, ['store:update'])).email,
    );
    const outsider = await as(other.owner.email);

    expect((await reader(http().get(base(shop)))).status).toBe(200);
    expect(
      (
        await reader(
          http()
            .put(`${base(shop)}/draft`)
            .send({ settings: { preset: 'minimal' } }),
        )
      ).status,
    ).toBe(403);
    expect((await reader(http().post(`${base(shop)}/publish`))).status).toBe(
      403,
    );
    expect(
      (
        await editor(
          http()
            .put(`${base(shop)}/draft`)
            .send({ settings: { preset: 'minimal' } }),
        )
      ).status,
    ).toBe(200);
    expect((await editor(http().post(`${base(shop)}/publish`))).status).toBe(
      200,
    );
    expect((await outsider(http().get(base(shop)))).status).toBe(404);
    expect(
      (
        await outsider(
          http()
            .put(`${base(shop)}/draft`)
            .send({ settings: {} }),
        )
      ).status,
    ).toBe(404);
    expect((await http().get(base(shop))).status).toBe(401);
  });

  it('the public design is only for businesses open to customers', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    await owner(
      http()
        .put(`${base(shop)}/draft`)
        .send({ settings: { preset: 'natural' } }),
    );
    await owner(http().post(`${base(shop)}/publish`));
    expect((await http().get(pub(shop))).status).toBe(200);
    await m().VendorModel.update(
      { status: 'suspended' },
      { where: { id: shop.vendor.id } },
    );
    expect((await http().get(pub(shop))).status).toBe(404);
  });

  it('serves the catalogue and previews unsaved designs without storing them', async () => {
    const cat = await http().get('/api/v1/storefront-design/catalogue');
    expect(cat.status).toBe(200);
    expect(cat.body.data.presets.map((p: any) => p.id)).toEqual([
      'minimal',
      'editorial',
      'modern',
      'luxury',
      'boutique',
      'bold',
      'natural',
    ]);

    const before = await m().StorefrontDesignModel.count();
    const prev = await http()
      .post('/api/v1/storefront-design/preview')
      .send({
        settings: {
          preset: 'boutique',
          colors: { primary: '#0f766e' },
          homepage: { blocks: [{ type: 'iframe' }, { type: 'about' }] },
        },
      });
    expect(prev.status).toBe(200);
    expect(prev.body.data.design.colors.primary).toBe('#0f766e');
    expect(
      prev.body.data.design.homepage.blocks.map((b: any) => b.type),
    ).toEqual(['about']);
    expect(prev.body.data.problems.map((p: any) => p.field)).toEqual([
      'homepage.blocks[0].type',
    ]);
    expect(await m().StorefrontDesignModel.count()).toBe(before);
  });

  it('filters GET /products by productType and refuses unknown kinds', async () => {
    const shop = await makeProduct(t.sequelize);
    const svc = await m().ProductModel.create(
      {
        name: `Haircut ${Date.now()}`,
        slug: `haircut-${Date.now()}`,
        store_id: shop.store.id,
        vendor_id: shop.vendor.id,
        status: 'published',
        product_type: 'service',
        is_active: true,
      },
      { validate: false },
    );
    const services = await http().get(
      `/api/v1/products?vendorId=${shop.vendor.id}&productType=service`,
    );
    expect(services.status).toBe(200);
    expect(services.body.data.map((p: any) => p.id)).toEqual([svc.id]);
    const both = await http().get(
      `/api/v1/products?vendorId=${shop.vendor.id}&productType=service,${shop.product.product_type}`,
    );
    expect(both.body.data.map((p: any) => p.id).sort()).toEqual(
      [shop.product.id, svc.id].sort(),
    );
    expect(
      (await http().get('/api/v1/products?productType=weapon')).status,
    ).toBe(400);
  });
});
