import { OWNER_ROLE_ID } from 'src/modules/user/permission/permissions.guard';
import * as request from 'supertest';
import { Sequelize as SequelizeLib } from 'sequelize';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct, paidOrder } from './fixtures';

const roleData = require('src/infrastructure/database/seeders/20260302000002-role-data.js');
const memberPermissions = require('src/infrastructure/database/seeders/20260302043003-member-permissions-data.js');

describe('seeded permissions', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;
  const qi = () => t.sequelize.getQueryInterface();

  beforeAll(async () => {
    t = await startTestApp();
    // The test schema may already hold rows the role seeder also inserts.
    await t.sequelize.query('DELETE FROM user_vendor_role_permissions');
    await t.sequelize.query('DELETE FROM permissions');
    await t.sequelize.query(`DELETE FROM roles WHERE id <> ${OWNER_ROLE_ID}`);
    await roleData.up(qi(), SequelizeLib);
    await roleData.up(qi(), SequelizeLib); // rerunnable on a database that has them
  });
  afterAll(async () => t?.close());

  async function staffWithRole(vendorId: number, roleName: string) {
    const { user } = await makeCustomer(t.sequelize);
    const role = await m().RoleModel.findOne({ where: { name: roleName } });
    await m().UserVendorRoleModel.create({ user_id: user.id, vendor_id: vendorId, role_id: role.id });
    return user;
  }

  it('gives store staff the order screens but not cancelling, and is safe to rerun', async () => {
    const shop = await makeProduct(t.sequelize);
    const p = await paidOrder(t, { shop });
    const staff = await staffWithRole(shop.vendor.id, 'store_staff');
    const manager = await staffWithRole(shop.vendor.id, 'store_manager');

    await memberPermissions.up(qi());
    await memberPermissions.up(qi()); // no duplicate-key error on rerun

    const call = async (email: string, method: 'get' | 'patch', path: string, body: any = {}) => {
      const token = await login(t.app, email);
      const req = (request(t.app.getHttpServer()) as any)[method](`/api/v1/vendors/${shop.vendor.id}/orders${path}`)
        .set('Authorization', `Bearer ${token}`);
      return (method === 'get' ? req : req.send(body)).then((r: any) => r.status);
    };
    expect(await call(staff.email, 'get', `/${p.order.id}`)).toBe(200);
    expect(await call(staff.email, 'patch', `/${p.order.id}/cancel`, { reason: 'x' })).toBe(403);
    expect(await call(staff.email, 'patch', `/${p.order.id}/fulfill`)).toBe(200);
    expect(await call(manager.email, 'patch', `/${p.order.id}/cancel`, { reason: 'Out of stock' })).toBe(200);
  });

  it('down removes the default grants', async () => {
    await memberPermissions.down(qi());
    expect(await m().UserVendorRolePermissionModel.count()).toBe(0);
  });
});
