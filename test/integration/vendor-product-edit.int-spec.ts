import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct } from './fixtures';

/** What Shop Admin's product form sends, on create and on edit. */
describe('vendor products: the edit form round-trips', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  async function shop() {
    const s = await makeProduct(t.sequelize);
    const token = await login(t.app, s.owner.email);
    const call = (method: 'get' | 'post' | 'patch' | 'delete', url: string, body?: any) => {
      const r = (http() as any)[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`);
      return body ? r.send(body) : r;
    };
    return { ...s, token, call, base: `/vendors/${s.vendor.id}/products` };
  }

  async function colour(vendorId: number | null = null, type = 'select') {
    const attr = await m().AttributeModel.create({
      vendor_id: vendorId,
      name: vendorId ? `Finish ${vendorId}` : 'Colour',
      slug: `attr-${vendorId ?? 'p'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type,
      sort_order: 0,
      is_active: true,
    });
    const navy = await m().AttributeValueModel.create({ attribute_id: attr.id, value: 'navy', display_value: 'Navy', sort_order: 0, is_active: true });
    return { attr, navy };
  }

  it('variant attributes save with an existing value or a new one, and survive an edit', async () => {
    const s = await shop();
    // A text attribute takes new values; a select one only its own
    const { attr, navy } = await colour(null, 'text');
    const created = await s.call('post', s.base, {
      name: 'Mug',
      slug: `mug-${s.vendor.id}`,
      store_id: s.store.id,
      base_price: 5000,
      product_type: 'physical',
      variants: [
        { sku: `MUG-N-${s.vendor.id}`, price: 5000, attribute_values: [{ attribute_id: attr.id, attribute_value_id: navy.id }] },
        { sku: `MUG-T-${s.vendor.id}`, price: 5000, attribute_values: [{ attribute_id: attr.id, attribute_value: 'Teal' }] },
      ],
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await m().ProductModel.findByPk(id)).product_type).toBe('variable');
    const links = await m().ProductVariantAttributeValueModel.findAll({ where: { attribute_id: attr.id } });
    expect(links).toHaveLength(2);
    expect(await m().AttributeValueModel.count({ where: { attribute_id: attr.id } })).toBe(2); // Teal was created

    // Neither an id nor a value: refused
    const neither = await s.call('patch', `${s.base}/${id}`, {
      variants: [{ sku: `MUG-N-${s.vendor.id}`, price: 5000, attribute_values: [{ attribute_id: attr.id }] }],
    });
    expect(neither.status).toBe(400);

    // Edit with the ids the form loaded: nothing changes
    const variants = (await s.call('get', `${s.base}/${id}`)).body.data.variants;
    const again = await s.call('patch', `${s.base}/${id}`, {
      variants: variants.map((v: any) => ({
        id: v.id,
        sku: v.sku,
        price: Number(v.price),
        attribute_values: v.attribute_values.map((av: any) => ({ attribute_id: av.attribute_id, attribute_value_id: av.attribute_value_id })),
      })),
    });
    expect(again.status).toBe(200);
    expect(await m().ProductVariantAttributeValueModel.count({ where: { attribute_id: attr.id } })).toBe(2);
  });

  it("another vendor's private attribute is refused and not listed", async () => {
    const s = await shop();
    const theirs = await colour((await makeProduct(t.sequelize)).vendor.id);
    const mine = await colour(s.vendor.id);
    const listed = await http().get(`/api/v1/attributes?vendor_id=${s.vendor.id}&limit=500`);
    const ids = listed.body.data.rows?.map((a: any) => a.id) ?? listed.body.data.map((a: any) => a.id);
    expect(ids).toContain(mine.attr.id);
    expect(ids).not.toContain(theirs.attr.id);

    const res = await s.call('post', s.base, {
      name: 'Bowl',
      slug: `bowl-${s.vendor.id}`,
      store_id: s.store.id,
      base_price: 5000,
      variants: [{ sku: `BOWL-${s.vendor.id}`, price: 5000, attribute_values: [{ attribute_id: theirs.attr.id, attribute_value_id: theirs.navy.id }] }],
    });
    expect(res.status).toBe(403);
  });

  it('barcode and MPN are kept, blanks and cleared prices become empty, and the section is shown', async () => {
    const s = await shop();
    const [v] = (await s.call('get', `${s.base}/${s.product.id}`)).body.data.variants;
    const res = await s.call('patch', `${s.base}/${s.product.id}`, {
      variants: [{ id: v.id, sku: v.sku, price: 9000, compare_at_price: 12000, barcode: ' 5901234123457 ', mpn: 'MPN-1' }],
    });
    expect(res.status).toBe(200);
    let row = await m().ProductVariantModel.findByPk(v.id);
    expect(row).toMatchObject({ barcode: '5901234123457', mpn: 'MPN-1' });
    expect(Number(row.compare_at_price)).toBe(12000);

    // Cleared in the form: sent as null / blank
    await s.call('patch', `${s.base}/${s.product.id}`, {
      variants: [{ id: v.id, sku: v.sku, price: 9000, compare_at_price: null, barcode: '', mpn: null }],
    });
    row = await m().ProductVariantModel.findByPk(v.id);
    expect(row.compare_at_price).toBeNull();
    expect(row.barcode).toBeNull();
    expect(row.mpn).toBeNull();

    const section = await m().SectionModel.create({ name: 'Kitchen', slug: `kitchen-${s.store.id}`, store_id: s.store.id, sort_order: 0, is_active: true });
    await m().ProductModel.update({ section_id: section.id }, { where: { id: s.product.id } });
    const one = await s.call('get', `${s.base}/${s.product.id}`);
    expect(one.body.data.section).toMatchObject({ id: section.id, name: 'Kitchen' });
  });

  it('a product can become a service and back; booking fields only stay on services', async () => {
    const s = await shop();
    const [v] = (await s.call('get', `${s.base}/${s.product.id}`)).body.data.variants;
    const toService = await s.call('patch', `${s.base}/${s.product.id}`, {
      product_type: 'service',
      variants: [{ id: v.id, sku: v.sku, price: 9000, service_duration_minutes: 45, service_capacity: 2 }],
    });
    expect(toService.status).toBe(200);
    expect((await m().ProductModel.findByPk(s.product.id)).product_type).toBe('service');
    expect(await m().ProductVariantModel.findByPk(v.id)).toMatchObject({ service_duration_minutes: 45, service_capacity: 2 });
    expect((await s.call('patch', `${s.base}/${s.product.id}`, {
      variants: [{ id: v.id, sku: v.sku, price: 9000, service_duration_minutes: 2 }],
    })).status).toBe(400);

    const back = await s.call('patch', `${s.base}/${s.product.id}`, { product_type: 'physical' });
    expect(back.status).toBe(200);
    expect((await m().ProductModel.findByPk(s.product.id)).product_type).toBe('simple');

    // Not a service: booking fields sent by mistake are ignored
    await s.call('patch', `${s.base}/${s.product.id}`, {
      variants: [{ id: v.id, sku: v.sku, price: 9000, service_duration_minutes: 90 }],
    });
    expect((await m().ProductVariantModel.findByPk(v.id)).service_duration_minutes).toBe(45);
  });

  it('a photo can be removed by its own vendor only', async () => {
    const s = await shop();
    const photo = await m().MediaModel.create({
      url: 'https://example.test/a.jpg',
      type: 'product_image',
      entity_type: 'product',
      entity_id: s.product.id,
      uploaded_by: s.owner.id,
    });
    const other = await shop();
    const theirs = await http()
      .delete(`/api/v1/products/${s.product.id}/gallery/${photo.id}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect([403, 404]).toContain(theirs.status); // not theirs (and not told it exists)
    expect(await m().MediaModel.findByPk(photo.id)).toBeTruthy();
    // A photo of a different product, through this product's route: not found
    const elsewhere = await http()
      .delete(`/api/v1/products/${other.product.id}/gallery/${photo.id}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(elsewhere.status).toBe(404);

    const mine = await http()
      .delete(`/api/v1/products/${s.product.id}/gallery/${photo.id}`)
      .set('Authorization', `Bearer ${s.token}`);
    expect(mine.status).toBe(200);
    expect(await m().MediaModel.findByPk(photo.id)).toBeNull();
  });
});
