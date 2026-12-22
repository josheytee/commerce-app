import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';

// Smallest valid PNG (1x1).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Vendor business categories: the storefront API and platform staff management. */
describe('categories', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let admin: string;
  const m = () => t.sequelize.models as any;
  let n = 0;
  const u = () => `${Date.now().toString(36)}${n++}`;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const a = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(a.user.id);
    admin = await login(t.app, a.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  const as = (token: string) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
    post: (url: string, body?: any) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: any) => http().patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => http().delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  });

  /** A main category with a subcategory; one selling vendor in each, with a product each. */
  async function tree() {
    const k = u();
    const main = await m().CategoryModel.create({ name: `Main ${k}`, slug: `main-${k}`, level: 0, sort_order: 2 });
    const sub = await m().CategoryModel.create({ name: `Sub ${k}`, slug: `sub-${k}`, level: 1, parent_id: main.id, sort_order: 1 });
    const a = await makeProduct(t.sequelize);
    const b = await makeProduct(t.sequelize);
    await a.vendor.update({ category_id: main.id });
    await b.vendor.update({ category_id: sub.id });
    return { main, sub, a, b, k };
  }

  it('the storefront gets active categories in order, with slugs, parents and real counts', async () => {
    const { main, sub, a, b } = await tree();
    // Not counted: a pending vendor in the main category, and an unpublished product
    const pending = await makeProduct(t.sequelize);
    await pending.vendor.update({ category_id: main.id, status: 'pending' });
    await m().ProductModel.create(
      { name: 'Draft', slug: `draft-${u()}`, store_id: a.store.id, vendor_id: a.vendor.id, status: 'draft', is_active: true, product_type: 'simple' },
      { validate: false },
    );

    const res = await http().get('/api/v1/categories');
    expect(res.status).toBe(200);
    const list = res.body.data;
    const m1 = list.find((c: any) => c.id === main.id);
    const s1 = list.find((c: any) => c.id === sub.id);
    expect(m1).toMatchObject({ slug: main.slug, parent_id: null, level: 0, vendor_count: 2, product_count: 2 });
    expect(s1).toMatchObject({ slug: sub.slug, parent_id: main.id, level: 1, vendor_count: 1, product_count: 1 });
    expect(typeof m1.sort_order).toBe('number');
    // Main categories come before subcategories
    expect(list.findIndex((c: any) => c.id === main.id)).toBeLessThan(list.findIndex((c: any) => c.id === sub.id));
    expect(list.every((c: any, i: number) => i === 0 || list[i - 1].level <= c.level)).toBe(true);
    void b;

    // Filtering by the main category takes in the subcategory
    const vendors = await http().get(`/api/v1/vendors?categoryId=${main.id}&limit=50`);
    const ids = (vendors.body.data ?? vendors.body.data?.data ?? []).map((v: any) => v.id);
    expect(ids).toEqual(expect.arrayContaining([a.vendor.id, b.vendor.id]));
    expect(ids).not.toContain(pending.vendor.id);
    const products = await http().get(`/api/v1/products?vendorCategoryId=${main.id}&limit=50`);
    const pids = products.body.data.map((p: any) => p.id);
    expect(pids).toEqual(expect.arrayContaining([a.product.id, b.product.id]));
    const onlySub = await http().get(`/api/v1/products?vendorCategoryId=${sub.id}&limit=50`);
    expect(onlySub.body.data.map((p: any) => p.id)).toEqual([b.product.id]);
  });

  it('one category by id or slug, with parent and subcategories; hidden or unknown is 404', async () => {
    const { main, sub } = await tree();
    const bySlug = await http().get(`/api/v1/categories/${main.slug}`);
    expect(bySlug.status).toBe(200);
    expect(bySlug.body.data).toMatchObject({ id: main.id, parent: null, vendor_count: 2 });
    expect(bySlug.body.data.children.map((c: any) => c.id)).toEqual([sub.id]);
    const byId = await http().get(`/api/v1/categories/${sub.id}`);
    expect(byId.body.data.parent).toMatchObject({ id: main.id, slug: main.slug });

    expect((await http().get('/api/v1/categories/no-such-category')).status).toBe(404);
    expect((await http().get('/api/v1/categories/999999')).status).toBe(404);

    // Hiding the main category hides its subcategory too
    await main.update({ is_active: false });
    expect((await http().get(`/api/v1/categories/${main.slug}`)).status).toBe(404);
    expect((await http().get(`/api/v1/categories/${sub.slug}`)).status).toBe(404);
    const ids = (await http().get('/api/v1/categories')).body.data.map((c: any) => c.id);
    expect(ids).not.toContain(main.id);
    expect(ids).not.toContain(sub.id);
  });

  it('only platform staff manage categories', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await login(t.app, shop.owner.email);
    expect((await as(owner).get('/admin/categories')).status).toBe(403);
    expect((await as(owner).post('/admin/categories', { name: 'Nope' })).status).toBe(403);
    expect((await http().get('/api/v1/admin/categories')).status).toBe(401);
  });

  it('staff add, rename, nest, reorder, hide and delete categories; each change is audited', async () => {
    const k = u();
    const api = as(admin);
    const created = await api.post('/admin/categories', { name: `  Kids & Baby ${k} ` , description: 'Toys' });
    expect(created.status).toBe(201);
    const kids = created.body.data;
    expect(kids).toMatchObject({ name: `Kids & Baby ${k}`, slug: `kids-baby-${k}`, level: 0, parent_id: null, is_active: true });
    expect(kids.sort_order).toBeGreaterThan(0);

    // Same name (any case) is refused; same made-up slug gets a suffix
    expect((await api.post('/admin/categories', { name: `kids & baby ${k}` })).status).toBe(409);
    const again = await api.post('/admin/categories', { name: `Kids Baby ${k}` });
    expect(again.body.data.slug).toBe(`kids-baby-${k}-2`);
    // A typed slug that is taken is refused, and a bad one is a 400
    expect((await api.post('/admin/categories', { name: `Other ${k}`, slug: kids.slug })).status).toBe(409);
    expect((await api.post('/admin/categories', { name: `Other ${k}`, slug: 'Bad Slug!' })).status).toBe(400);
    expect((await api.post('/admin/categories', { name: 'x' })).status).toBe(400);

    // A subcategory
    const toys = (await api.post('/admin/categories', { name: `Toys ${k}`, parent_id: kids.id })).body.data;
    expect(toys).toMatchObject({ parent_id: kids.id, level: 1 });
    // Two levels only, and no loops
    expect((await api.post('/admin/categories', { name: `Lego ${k}`, parent_id: toys.id })).status).toBe(400);
    expect((await api.patch(`/admin/categories/${kids.id}`, { parent_id: again.body.data.id })).status).toBe(400); // has a subcategory
    expect((await api.patch(`/admin/categories/${kids.id}`, { parent_id: kids.id })).status).toBe(400);
    expect((await api.post('/admin/categories', { name: `Orphan ${k}`, parent_id: 999999 })).status).toBe(400);

    // Rename, re-slug from the name, reorder, clear the description, hide
    const edited = await api.patch(`/admin/categories/${kids.id}`, {
      name: `Kids ${k}`,
      slug: '',
      sort_order: 0,
      description: '  ',
      is_active: false,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ name: `Kids ${k}`, slug: `kids-${k}`, sort_order: 0, description: null, is_active: false });
    // Hidden: not on the storefront, still listed for staff with its counts
    expect((await http().get(`/api/v1/categories/kids-${k}`)).status).toBe(404);
    const listed = (await api.get('/admin/categories')).body.data.find((c: any) => c.id === kids.id);
    expect(listed).toMatchObject({ is_active: false, children_count: 1, all_vendor_count: 0 });

    // Move the subcategory to be a main category
    const moved = await api.patch(`/admin/categories/${toys.id}`, { parent_id: null });
    expect(moved.body.data).toMatchObject({ parent_id: null, level: 0 });

    // A category a business uses can't be deleted (hide it instead)
    const shop = await makeProduct(t.sequelize);
    await shop.vendor.update({ category_id: toys.id, status: 'suspended' });
    const blocked = await api.delete(`/admin/categories/${toys.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/1 business uses/);
    await shop.vendor.update({ category_id: null });
    expect((await api.delete(`/admin/categories/${toys.id}`)).status).toBe(200);
    expect(await m().CategoryModel.findByPk(toys.id)).toBeNull();

    const audit = await m().AuditLogModel.findAll({ where: { entity: 'category', entity_id: kids.id }, order: [['id', 'ASC']] });
    expect(audit.map((a: any) => a.action)).toEqual(['category.create', 'category.update']);
    expect(audit[1].old_values.name).toBe(`Kids & Baby ${k}`);
    expect((await m().AuditLogModel.count({ where: { entity: 'category', entity_id: toys.id, action: 'category.delete' } }))).toBe(1);
  });

  it('a main category with subcategories cannot be deleted', async () => {
    const { main } = await tree();
    const res = await as(admin).delete(`/admin/categories/${main.id}`);
    expect(res.status).toBe(409);
  });

  it('staff upload and remove the category picture; a non-image is refused', async () => {
    const k = u();
    const cat = (await as(admin).post('/admin/categories', { name: `Pics ${k}` })).body.data;
    const up = (body: Buffer, name = 'cat.png', type = 'image/png') =>
      http().post(`/api/v1/admin/categories/${cat.id}/image`).set('Authorization', `Bearer ${admin}`).attach('image', body, { filename: name, contentType: type });

    const first = await up(PNG);
    expect(first.status).toBe(200);
    expect(first.body.data.image).toMatch(/\.png$/);
    const second = await up(PNG);
    expect(second.body.data.image).not.toBe(first.body.data.image);
    // The old picture's record is gone: one per category
    expect(await m().MediaModel.count({ where: { entity_type: 'category', entity_id: cat.id } })).toBe(1);
    expect((await http().get(`/api/v1/categories/${cat.slug}`)).body.data.image).toBe(second.body.data.image);

    expect((await up(Buffer.from('<html></html>'), 'x.png')).status).toBe(400);

    const removed = await as(admin).delete(`/admin/categories/${cat.id}/image`);
    expect(removed.body.data.image).toBeNull();
    expect(await m().MediaModel.count({ where: { entity_type: 'category', entity_id: cat.id } })).toBe(0);
  });

  it('a new business can only choose a listed category', async () => {
    const k = u();
    const shown = await m().CategoryModel.create({ name: `Shown ${k}`, slug: `shown-${k}` });
    const hidden = await m().CategoryModel.create({ name: `Hidden ${k}`, slug: `hidden-${k}`, is_active: false });
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    const make = (category_id: number) =>
      as(token).post('/vendors', { business_name: `Biz ${k}`, slug: `biz-${k}-${category_id}`, business_phone: '+2348031112222', category_id });
    expect((await make(hidden.id)).status).toBe(400);
    expect((await make(999999)).status).toBe(400);
    const ok = await make(shown.id);
    expect(ok.status).toBe(201);
    expect((await m().VendorModel.findByPk(ok.body.data.id)).category_id).toBe(shown.id);
  });
});
