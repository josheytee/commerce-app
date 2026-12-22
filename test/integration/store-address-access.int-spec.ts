/**
 * P0-2: a vendor must never reach a customer's address through a store.
 * Stores used to accept `address_id` from the vendor, and the store GET then
 * returned whatever address that id pointed at.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct, paidOrder } from './fixtures';

describe('store addresses: vendors only reach their own', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  it("refuses a customer's address id on store update, and GET never shows it", async () => {
    const shop = await makeProduct(t.sequelize);
    const victim = await makeCustomer(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const url = `/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}`;

    const patch = await http().patch(url).set(auth(token)).send({ address_id: victim.address.id });
    expect(patch.status).toBe(400);
    expect(JSON.stringify(patch.body)).not.toContain('Allen Avenue');

    const after = await m().StoreModel.findByPk(shop.store.id);
    expect(after.address_id).toBeNull();

    const get = await http().get(url).set(auth(token));
    expect(get.status).toBe(200);
    expect(JSON.stringify(get.body)).not.toContain('Allen Avenue');
    expect(JSON.stringify(get.body)).not.toContain('Ada Buyer');
  });

  it("ignores a customer's address id sent on store create", async () => {
    const shop = await makeProduct(t.sequelize);
    const victim = await makeCustomer(t.sequelize);
    const token = await login(t.app, shop.owner.email);

    const res = await http()
      .post(`/api/v1/vendors/${shop.vendor.id}/stores`)
      .set(auth(token))
      .send({ name: 'Snoop Store', address_id: victim.address.id });
    expect(res.status).toBe(201);
    expect(res.body.data.address_id).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('Allen Avenue');
  });

  it("refuses another vendor's store address id too", async () => {
    const mine = await makeProduct(t.sequelize);
    const theirs = await makeProduct(t.sequelize);
    const theirAddress = await m().AddressModel.create(
      { addressable_id: theirs.store.id, addressable_type: 'store', address_line1: '9 Their Road', city_id: 1, state_id: 1, country_id: 1 },
      { validate: false, hooks: false },
    );
    const token = await login(t.app, mine.owner.email);
    const res = await http()
      .patch(`/api/v1/vendors/${mine.vendor.id}/stores/${mine.store.id}`)
      .set(auth(token))
      .send({ address_id: theirAddress.id });
    expect(res.status).toBe(400);
    expect((await m().StoreModel.findByPk(mine.store.id)).address_id).toBeNull();
  });

  it("lets a vendor switch between their own store's addresses", async () => {
    const shop = await makeProduct(t.sequelize);
    const victim = await makeCustomer(t.sequelize);
    const own = await m().AddressModel.create(
      { addressable_id: shop.store.id, addressable_type: 'store', address_line1: '2 Own Street', city_id: 1, state_id: 1, country_id: 1 },
      { validate: false, hooks: false },
    );
    const token = await login(t.app, shop.owner.email);
    const url = `/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}`;

    // A customer's address id on the same route is still refused.
    const res = await http().patch(url).set(auth(token)).send({ address_id: own.id });
    expect(res.status).toBe(200);
    expect((await m().StoreModel.findByPk(shop.store.id)).address_id).toBe(own.id);
    const bad = await http().patch(url).set(auth(token)).send({ address_id: victim.address.id });
    expect(bad.status).toBe(400);
    expect((await m().StoreModel.findByPk(shop.store.id)).address_id).toBe(own.id);
  });

  it("won't let a vendor add an address to another vendor's store", async () => {
    const mine = await makeProduct(t.sequelize);
    const theirs = await makeProduct(t.sequelize);
    const token = await login(t.app, mine.owner.email);
    const res = await http()
      .post(`/api/v1/stores/${theirs.store.id}/addresses`)
      .set(auth(token))
      .send({
        addressable_id: theirs.store.id, addressable_type: 'store', address_line1: '1 Hijack Road',
        city_id: 1, state_id: 1, country_id: 1,
      });
    expect([403, 404]).toContain(res.status);
    expect((await m().StoreModel.findByPk(theirs.store.id)).address_id).toBeNull();
  });

  it('the cleanup migration unlinks stores pointing at an address that is not theirs', async () => {
    const shop = await makeProduct(t.sequelize);
    const victim = await makeCustomer(t.sequelize);
    const fine = await makeProduct(t.sequelize);
    const own = await m().AddressModel.create(
      { addressable_id: fine.store.id, addressable_type: 'store', address_line1: '3 Fine Way', city_id: 1, state_id: 1, country_id: 1 },
      { validate: false, hooks: false },
    );
    // Planted the way the old API allowed.
    await t.sequelize.query('UPDATE stores SET address_id = :a WHERE id = :s', { replacements: { a: victim.address.id, s: shop.store.id } });
    await t.sequelize.query('UPDATE stores SET address_id = :a WHERE id = :s', { replacements: { a: own.id, s: fine.store.id } });

    const migration = require('src/infrastructure/database/migrations/20261229000001-unlink-foreign-store-addresses.js');
    await migration.up(t.sequelize.getQueryInterface(), require('sequelize'));
    await migration.up(t.sequelize.getQueryInterface(), require('sequelize')); // idempotent

    expect((await m().StoreModel.findByPk(shop.store.id)).address_id).toBeNull();
    expect((await m().StoreModel.findByPk(fine.store.id)).address_id).toBe(own.id);
  });

  it('checkout and fulfilment still see the buyer address on the order', async () => {
    const { shop, order, buyer } = await paidOrder(t);
    expect(order.status).toBe('confirmed');
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .get(`/api/v1/vendors/${shop.vendor.id}/orders/${order.id}`)
      .set(auth(token));
    expect(res.status).toBe(200);
    // The vendor fulfilling this order needs where to deliver it.
    expect(JSON.stringify(res.body)).toContain(buyer.address.address_line1);
  });
});
