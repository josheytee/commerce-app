import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeMember, makeProduct } from './fixtures';

describe('GET auth/profile/vendors reports access per business', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const mine = async (email: string) => {
    const token = await login(t.app, email);
    const res = await http().get('/api/v1/auth/profile/vendors').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    return res.body.data as any[];
  };

  it('owners are owners', async () => {
    const shop = await makeProduct(t.sequelize);
    const [vendor] = await mine(shop.owner.email);
    expect(vendor.id).toBe(shop.vendor.id);
    expect(vendor.access).toEqual({ is_owner: true, role: 'vendor_owner', permissions: [] });
  });

  it('staff get their role and permissions', async () => {
    const shop = await makeProduct(t.sequelize);
    const staff = await makeMember(t.sequelize, shop.vendor.id, ['order:view', 'finance:view']);
    const [vendor] = await mine(staff.email);
    expect(vendor.access.is_owner).toBe(false);
    expect(vendor.access.permissions).toEqual(['finance:view', 'order:view']);
    expect(vendor.access.role).toMatch(/^staff_/);
  });
});
