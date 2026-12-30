import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct } from './fixtures';

/** A product goes live only through the publish checks, whichever way it is published. */
describe('vendor products: publishing runs the publish checks', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  async function shop() {
    const s = await makeProduct(t.sequelize);
    const token = await login(t.app, s.owner.email);
    const call = (method: 'post' | 'patch', url: string, body: any = {}) =>
      (request(t.app.getHttpServer()) as any)
        [method](`/api/v1${url}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    return { ...s, call, base: `/vendors/${s.vendor.id}/products` };
  }

  const image = (productId: number) =>
    m().MediaModel.create(
      {
        url: `https://cdn.test/${productId}.jpg`,
        type: 'product_image',
        entity_type: 'product',
        entity_id: productId,
        is_primary: true,
        sort_order: 0,
      },
      { validate: false },
    );

  const newProduct = (
    s: Awaited<ReturnType<typeof shop>>,
    status: string,
    stock = 3,
  ) =>
    s.call('post', s.base, {
      name: 'Lamp',
      slug: `lamp-${s.vendor.id}-${status}-${stock}`,
      store_id: s.store.id,
      base_price: 5000,
      product_type: 'physical',
      status,
      variants: [
        {
          sku: `LAMP-${s.vendor.id}-${status}-${stock}`,
          price: 5000,
          inventory: { stock_quantity: stock },
        },
      ],
    });

  it('create with status published is refused without an image, and nothing is saved', async () => {
    const s = await shop();
    const res = await newProduct(s, 'published');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/image/i);
    expect(
      await m().ProductModel.count({
        where: { vendor_id: s.vendor.id, name: 'Lamp' },
      }),
    ).toBe(0);
  });

  it('an edit cannot publish a product that fails the checks; a draft edit still saves', async () => {
    const s = await shop();
    const created = await newProduct(s, 'draft');
    expect(created.status).toBe(201);
    const id = created.body.data.id;

    const noImage = await s.call('patch', `${s.base}/${id}`, {
      status: 'published',
    });
    expect(noImage.status).toBe(400);
    expect((await m().ProductModel.findByPk(id)).status).toBe('draft');

    expect(
      (
        await s.call('patch', `${s.base}/${id}`, {
          name: 'Desk lamp',
          status: 'draft',
        })
      ).status,
    ).toBe(200);

    await image(id);
    const ok = await s.call('patch', `${s.base}/${id}`, {
      status: 'published',
    });
    expect(ok.status).toBe(200);
    const saved = await m().ProductModel.findByPk(id);
    expect(saved.status).toBe('published');
    expect(saved.published_at).toBeTruthy();

    // Already published: other edits are not re-checked
    expect(
      (
        await s.call('patch', `${s.base}/${id}`, {
          name: 'Lamp',
          status: 'published',
        })
      ).status,
    ).toBe(200);
  });

  it('no stock on any variant: refused', async () => {
    const s = await shop();
    const id = (await newProduct(s, 'draft', 0)).body.data.id;
    await image(id);
    const res = await s.call('patch', `${s.base}/${id}`, {
      status: 'published',
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/stock/i);
  });

  it('publish and unpublish actions', async () => {
    const s = await shop();
    const id = (await newProduct(s, 'draft')).body.data.id;

    expect((await s.call('post', `${s.base}/${id}/publish`)).status).toBe(400);
    await image(id);
    const pub = await s.call('post', `${s.base}/${id}/publish`);
    expect(pub.status).toBe(200);
    expect(pub.body.data.status).toBe('published');

    const unpub = await s.call('post', `${s.base}/${id}/unpublish`);
    expect(unpub.status).toBe(200);
    expect(unpub.body.data.status).toBe('draft');
    expect((await s.call('post', `${s.base}/${id}/unpublish`)).status).toBe(
      400,
    );
  });

  it("another vendor can't publish or unpublish my product", async () => {
    const mine = await shop();
    const other = await shop();
    for (const action of ['publish', 'unpublish']) {
      const res = await other.call(
        'post',
        `${other.base}/${mine.product.id}/${action}`,
      );
      expect([403, 404]).toContain(res.status);
    }
    expect((await m().ProductModel.findByPk(mine.product.id)).status).toBe(
      'published',
    );
  });
});
