import * as request from 'supertest';
import { Sequelize as SequelizeLib } from 'sequelize';
import { startTestApp, TestApp } from './app';
import { login, makeCategory, makeCustomer, makeProduct } from './fixtures';

const roleData = require('src/infrastructure/database/seeders/20260302000002-role-data.js');

describe('vendor onboarding: a user creates their business', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    // The roles as every environment has them (owner = vendor_owner).
    await roleData.up(t.sequelize.getQueryInterface(), SequelizeLib);
  });
  afterAll(async () => t?.close());

  it('creates the vendor and makes the user its owner', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    const slug = `onboard-${Date.now()}`;

    const res = await http()
      .post('/api/v1/vendors')
      .set('Authorization', `Bearer ${token}`)
      .send({ business_name: 'Onboard Test Shop', slug, business_phone: '+2348031112222', category_id: (await makeCategory(t.sequelize)).id });
    expect(res.status).toBe(201);
    const vendorId = res.body.data.id;

    const membership = await m().UserVendorRoleModel.findOne({
      where: { user_id: user.id, vendor_id: vendorId },
    });
    const role = await m().RoleModel.findByPk(membership?.role_id);
    expect(role?.name).toBe('vendor_owner');

    // The new business is in the user's list, and its vendor routes open.
    const mine = await http().get('/api/v1/auth/profile/vendors').set('Authorization', `Bearer ${token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((v: any) => v.id)).toContain(vendorId);
    const balance = await http().get(`/api/v1/vendors/${vendorId}/balance`).set('Authorization', `Bearer ${token}`);
    expect(balance.status).toBe(200);
  });

  it('treats a vendor_owner member as an owner', async () => {
    // Owner by role only: the vendor record names someone else.
    const shop = await makeProduct(t.sequelize);
    const { user: other } = await makeCustomer(t.sequelize);
    await m().VendorModel.update({ user_id: other.id }, { where: { id: shop.vendor.id } });
    const role = await m().RoleModel.findOne({ where: { name: 'vendor_owner' } });
    const membership = await m().UserVendorRoleModel.findOne({
      where: { user_id: shop.owner.id, vendor_id: shop.vendor.id },
    });
    expect(membership?.role_id).toBe(role.id);
    const token = await login(t.app, shop.owner.email);

    // The balance needs a finance permission this member was never given.
    const balance = await http()
      .get(`/api/v1/vendors/${shop.vendor.id}/balance`)
      .set('Authorization', `Bearer ${token}`);
    expect(balance.status).toBe(200);
  });

  // WF-8: vendors.category_id is NOT NULL once categories are seeded, so a
  // business without one failed with a 500. It is required and checked.
  it('requires a category that exists', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    const send = (extra: Record<string, unknown>) =>
      http()
        .post('/api/v1/vendors')
        .set('Authorization', `Bearer ${token}`)
        .send({ business_name: 'No Category Shop', slug: `no-cat-${Date.now()}`, business_phone: '+2348031112222', ...extra });

    for (const extra of [{}, { category_id: null }, { category_id: 'abc' }, { category_id: 0 }, { category_id: 99999999 }]) {
      const res = await send(extra);
      expect([res.status, extra]).toEqual([400, extra]);
    }
    expect(await m().VendorModel.count({ where: { business_name: 'No Category Shop' } })).toBe(0);
    expect((await send({ category_id: (await makeCategory(t.sequelize)).id })).status).toBe(201);
  });
});
