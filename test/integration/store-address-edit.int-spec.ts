/**
 * WF-7: store address phones are accepted as people type them and stored
 * as digits (optional leading +). WF-9: a vendor lists and edits their
 * store's address with Shop Admin's payload; the id can't be rewritten.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';

describe('store addresses: phone format and editing', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  let place: { city_id: number; state_id: number; country_id: number };

  // The shape Shop Admin sends (app/utils/storeSetup.ts addressPayload + withStore)
  const payload = (storeId: number, phone: string) => ({
    addressable_id: storeId,
    addressable_type: 'store',
    address_type: 'both',
    label: 'Main shop',
    contact_name: 'Bola Seller',
    contact_phone: phone,
    address_line1: '12 Admiralty Way',
    address_line2: 'Lekki Phase 1',
    landmark: 'Near the roundabout',
    ...place,
    postal_code: '106104',
    is_default: true,
  });

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    const { address } = await makeCustomer(t.sequelize);
    place = { city_id: address.city_id, state_id: address.state_id, country_id: address.country_id };
  });
  afterAll(async () => t?.close());

  it.each([
    ['0803 123 4567', '08031234567'],
    ['+234-803-123-4567', '+2348031234567'],
    ['(0803) 123.4567', '08031234567'],
    ['+2348031234567', '+2348031234567'],
  ])('accepts %s and stores %s', async (typed, stored) => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .post(`/api/v1/stores/${shop.store.id}/addresses`)
      .set(auth(token))
      .send(payload(shop.store.id, typed));
    expect(res.status).toBe(201);
    expect(res.body.data.contact_phone).toBe(stored);
    expect((await m().AddressModel.findByPk(res.body.data.id)).contact_phone).toBe(stored);
  });

  it.each(['12345', '0803abc4567', '++2348031234567', '0803 123 4567 8901 23'])('refuses %s', async (typed) => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .post(`/api/v1/stores/${shop.store.id}/addresses`)
      .set(auth(token))
      .send(payload(shop.store.id, typed));
    expect(res.status).toBe(400);
  });

  it('lists and edits the store address; the store stays linked and the id cannot change', async () => {
    const shop = await makeProduct(t.sequelize);
    const token = await login(t.app, shop.owner.email);
    const base = `/api/v1/stores/${shop.store.id}/addresses`;
    const created = await http().post(base).set(auth(token)).send(payload(shop.store.id, '08031234567'));
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await m().StoreModel.findByPk(shop.store.id)).address_id).toBe(id);

    const list = await http().get(base).set(auth(token));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain('12 Admiralty Way');

    const edited = await http()
      .put(`${base}/${id}`)
      .set(auth(token))
      .send({ ...payload(shop.store.id, '0809 999 8888'), address_line1: '14 Admiralty Way', id: id + 100000 });
    expect(edited.status).toBe(200);

    const row = await m().AddressModel.findByPk(id);
    expect(row.address_line1).toBe('14 Admiralty Way');
    expect(row.contact_phone).toBe('08099998888');
    expect(await m().AddressModel.findByPk(id + 100000)).toBeNull();
    expect((await m().StoreModel.findByPk(shop.store.id)).address_id).toBe(id);

    const bad = await http().put(`${base}/${id}`).set(auth(token)).send({ contact_phone: '12' });
    expect(bad.status).toBe(400);
  });

  it("refuses another vendor's store address", async () => {
    const mine = await makeProduct(t.sequelize);
    const theirs = await makeProduct(t.sequelize);
    const theirToken = await login(t.app, theirs.owner.email);
    const created = await http()
      .post(`/api/v1/stores/${theirs.store.id}/addresses`)
      .set(auth(theirToken))
      .send(payload(theirs.store.id, '08031234567'));
    const token = await login(t.app, mine.owner.email);
    const res = await http()
      .put(`/api/v1/stores/${mine.store.id}/addresses/${created.body.data.id}`)
      .set(auth(token))
      .send({ address_line1: '1 Hijack Road' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await m().AddressModel.findByPk(created.body.data.id)).address_line1).toBe('12 Admiralty Way');
  });
});
