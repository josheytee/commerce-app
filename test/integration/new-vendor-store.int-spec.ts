/**
 * P0-3: a brand-new vendor sets up shop with the exact payloads Shop Admin
 * sends (StoreCreateDrawer, AddressCreate, SectionCreateDrawer), on a
 * database with no seeded vendors, stores or sections.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { makeProduct } from './fixtures';

const roleData = require('src/infrastructure/database/seeders/20260302000002-role-data.js');

describe('a new vendor creates and runs a store', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    await roleData.up(t.sequelize.getQueryInterface(), require('sequelize'));
  });
  afterAll(async () => t?.close());

  it('sign up → business → store → address → section → product', async () => {
    // Location rows the address form picks from.
    const country = await m().CountryModel.create({ name: 'Nigeria', code: 'NG' });
    const state = await m().StateModel.create({ name: 'Lagos', country_id: country.id });
    const city = await m().CityModel.create({ name: 'Yaba', state_id: state.id });

    const reg = await http()
      .post('/api/auth/register')
      .send({ name: 'Bisi Seller', email: 'bisi@example.test', password: 'a-long-password' });
    expect(reg.status).toBe(201);
    const auth = { Authorization: `Bearer ${reg.body.data.access_token}` };

    const vendor = await http()
      .post('/api/v1/vendors')
      .set(auth)
      .send({ business_name: 'Bisi Crafts', slug: 'bisi-crafts', business_phone: '+2348031112222' });
    expect(vendor.status).toBe(201);
    const v = vendor.body.data.id;

    // StoreCreateDrawer.vue
    const store = await http()
      .post(`/api/v1/vendors/${v}/stores`)
      .set(auth)
      .send({
        name: 'Yaba',
        description: 'Handmade bags and beads',
        address_id: null,
        meta_title: 'Bisi Crafts Yaba',
        meta_description: 'Handmade bags and beads from Yaba',
        tags: ['bags', 'beads'],
        status: 'inactive',
      });
    expect(store.status).toBe(201);
    const s = store.body.data.id;
    expect(store.body.data.slug).toBeTruthy();

    // AddressCreate.vue → StoresRepository.createStoreAddress
    const address = await http()
      .post(`/api/v1/stores/${s}/addresses`)
      .set(auth)
      .send({
        addressable_id: s,
        addressable_type: 'store',
        address_type: 'both',
        label: 'Shop front',
        contact_name: 'Bisi Seller',
        contact_phone: '08031112222',
        address_line1: '12 Herbert Macaulay Way',
        city_id: city.id,
        state_id: state.id,
        country_id: country.id,
        postal_code: '101245',
        is_default: true,
      });
    expect(address.status).toBe(201);
    const linked = await m().StoreModel.findByPk(s);
    expect(linked.address_id).toBeTruthy();

    // SectionCreateDrawer.vue (no slug; store_id also in the body)
    const section = await http()
      .post(`/api/v1/vendors/${v}/stores/${s}/sections`)
      .set(auth)
      .send({ name: 'Bags', description: 'Woven and leather bags', parent_id: null, store_id: s, cover: null });
    expect(section.status).toBe(201);
    expect(section.body.data.slug).toMatch(/^bags/);
    expect(section.body.data.store_id).toBe(s);

    const product = await http()
      .post(`/api/v1/vendors/${v}/products`)
      .set(auth)
      .send({
        name: 'Aso-oke tote',
        slug: 'aso-oke-tote',
        status: 'draft',
        store_id: s,
        section_id: section.body.data.id,
        base_price: 15000,
        variants: [{ variant_name: 'Default', sku: 'TOTE-1', price: 15000, inventory: { stock_quantity: 4 } }],
      });
    expect(product.status).toBe(201);

    // Manage: rename, open, and see the store with its address.
    const open = await http().patch(`/api/v1/vendors/${v}/stores/${s}`).set(auth).send({ name: 'Yaba Shop', status: 'active' });
    expect(open.status).toBe(200);
    const get = await http().get(`/api/v1/vendors/${v}/stores/${s}`).set(auth);
    expect(get.status).toBe(200);
    expect(get.body.data.name).toBe('Yaba Shop');
    expect(get.body.data.address.address_line1).toBe('12 Herbert Macaulay Way');
  });

  it('refuses a store address with a junk postal code or phone', async () => {
    const shop = await makeProduct(t.sequelize);
    const { login } = await import('./fixtures');
    const token = await login(t.app, shop.owner.email);
    const base = { addressable_id: shop.store.id, addressable_type: 'store', address_line1: '1 Road', city_id: 1, state_id: 1, country_id: 1 };
    for (const bad of [{ postal_code: '!!' }, { contact_phone: 'call me' }]) {
      const res = await http()
        .post(`/api/v1/stores/${shop.store.id}/addresses`)
        .set('Authorization', `Bearer ${token}`)
        .send({ ...base, ...bad });
      expect(res.status).toBe(400);
    }
  });

  it('two stores can each have a section with the same name', async () => {
    const a = await makeProduct(t.sequelize);
    const b = await makeProduct(t.sequelize);
    for (const shop of [a, b]) {
      const { login } = await import('./fixtures');
      const token = await login(t.app, shop.owner.email);
      const res = await http()
        .post(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/sections`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'New In' });
      expect(res.status).toBe(201);
    }
  });

  it("a section's store comes from the URL, never the body", async () => {
    const mine = await makeProduct(t.sequelize);
    const theirs = await makeProduct(t.sequelize);
    const { login } = await import('./fixtures');
    const token = await login(t.app, mine.owner.email);
    const res = await http()
      .post(`/api/v1/vendors/${mine.vendor.id}/stores/${mine.store.id}/sections`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Smuggled', store_id: theirs.store.id });
    expect(res.status).toBe(201);
    expect(res.body.data.store_id).toBe(mine.store.id);
    expect(await m().SectionModel.count({ where: { store_id: theirs.store.id } })).toBe(0);
  });
});
