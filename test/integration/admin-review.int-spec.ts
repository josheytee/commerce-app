import * as request from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5c20000000049454e44ae426082', 'hex');

describe('platform review of vendors, stores and products', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let adminToken: string;
  let cart: CartService;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    cart = t.app.get(CartService);
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await t?.close();
  });

  type Shop = Awaited<ReturnType<typeof makeProduct>>;
  const asAdmin = (req: request.Test) => req.set('Authorization', `Bearer ${adminToken}`);
  const as = (token: string) => (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  const addToCart = (customerId: number, shop: Shop) =>
    cart.addToCart(customerId, {
      product_id: shop.product.id,
      product_variant_id: shop.variant.id,
      store_id: shop.store.id,
      quantity: 1,
    } as any);
  const visible = async (shop: Shop) => {
    const detail = await http().get(`/api/products/${shop.product.id}`);
    const list = await http().get('/api/products?limit=100');
    const listed = JSON.stringify(list.body).includes(shop.product.slug);
    expect(detail.status === 200).toBe(listed);
    return listed;
  };
  const emails = (template: string) => m().NotificationModel.findAll({ where: { template } });

  it('is for platform staff only', async () => {
    const shop = await makeProduct(t.sequelize);
    const vendorToken = await login(t.app, shop.owner.email);
    for (const url of ['/api/admin/stores', '/api/admin/products', `/api/admin/vendors/${shop.vendor.id}/documents`]) {
      expect((await http().get(url)).status).toBe(401);
      expect((await as(vendorToken)(http().get(url))).status).toBe(403);
    }
    const res = await as(vendorToken)(http().post(`/api/admin/stores/${shop.store.id}/suspend`)).send({ reason: 'self-service' });
    expect(res.status).toBe(403);
  });

  // ---------------- Stores ----------------

  describe('stores', () => {
    it('suspending hides the store and its products and stops sales; reinstating puts back what the vendor had', async () => {
      const shop = await makeProduct(t.sequelize);
      const buyer = await makeCustomer(t.sequelize);
      expect(await visible(shop)).toBe(true);
      await shop.store.update({ status: 'inactive' }); // the vendor's own setting: closed for now
      expect(await visible(shop)).toBe(false);

      expect((await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/suspend`)).send({})).status).toBe(400); // reason needed
      const suspended = await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/suspend`)).send({ reason: 'Selling fakes' });
      expect(suspended.status).toBe(200);
      expect(suspended.body.data.status).toBe('suspended');

      expect(await visible(shop)).toBe(false);
      await expect(addToCart(buyer.customer.id, shop)).rejects.toThrow('not available');
      const profile = await http().get(`/api/vendors/slug/${shop.vendor.slug}`);
      expect(JSON.stringify(profile.body)).not.toContain(shop.store.slug);

      // The vendor can't lift it themselves
      const vendorToken = await login(t.app, shop.owner.email);
      await as(vendorToken)(http().patch(`/api/vendors/${shop.vendor.id}/stores/${shop.store.id}`)).send({ status: 'active' });
      await shop.store.reload();
      expect(shop.store.status).toBe('suspended');

      const back = await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/reinstate`)).send({});
      expect(back.body.data.status).toBe('inactive');
      // Still closed, as the vendor left it, until they open it again
      expect(await visible(shop)).toBe(false);
      await as(vendorToken)(http().patch(`/api/vendors/${shop.vendor.id}/stores/${shop.store.id}`)).send({ status: 'active' });
      expect(await visible(shop)).toBe(true);
      await addToCart(buyer.customer.id, shop);

      const history = await asAdmin(http().get(`/api/admin/stores/${shop.store.id}/history`));
      expect(history.body.data.map((h: any) => h.action)).toEqual(['store.reinstate', 'store.suspend']);
      expect(history.body.data[1].new_values.reason).toBe('Selling fakes');
      expect((await emails('store.suspended')).some((n: any) => n.data.store_name === shop.store.name)).toBe(true);
      expect((await emails('store.reinstated')).some((n: any) => n.data.store_name === shop.store.name)).toBe(true);
    });

    it('verify gives the badge on the public profile; unverify needs a reason', async () => {
      const shop = await makeProduct(t.sequelize);
      const verified = await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/verify`)).send({});
      expect(verified.body.data).toMatchObject({ is_verified: true });
      expect(verified.body.data.verified_at).toBeTruthy();
      const profile = await http().get(`/api/vendors/slug/${shop.vendor.slug}`);
      expect(JSON.stringify(profile.body)).toMatch(new RegExp(`"slug":"${shop.store.slug}"[^}]*"is_verified":true|"is_verified":true[^}]*"slug":"${shop.store.slug}"`));

      const product = await http().get(`/api/products/${shop.product.id}`);
      expect(product.body.data.store).toMatchObject({ id: shop.store.id, verified: true });

      expect((await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/unverify`)).send({})).status).toBe(400);
      const un = await asAdmin(http().post(`/api/admin/stores/${shop.store.id}/unverify`)).send({ reason: 'Moved address' });
      expect(un.body.data.is_verified).toBe(false);
    });

    it('lists and searches stores with counts, and shows one in full', async () => {
      const shop = await makeProduct(t.sequelize);
      const list = await asAdmin(http().get(`/api/admin/stores?search=${encodeURIComponent(shop.vendor.business_name)}`));
      expect(list.status).toBe(200);
      const row = list.body.data.find((s: any) => s.id === shop.store.id);
      expect(row).toMatchObject({ vendor: { id: shop.vendor.id } });
      expect(Number(row.live_product_count)).toBe(1);

      const one = await asAdmin(http().get(`/api/admin/stores/${shop.store.id}`));
      expect(one.body.data.recent_products.map((p: any) => p.id)).toEqual([shop.product.id]);
      expect(one.body.data.vendor.user.email).toBe(shop.owner.email);
    });
  });

  // ---------------- Products ----------------

  describe('products', () => {
    it('shoppers report; staff take it down (vendor told why), the vendor asks for review, staff restore', async () => {
      const shop = await makeProduct(t.sequelize);
      const reporter = await makeCustomer(t.sequelize);
      const other = await makeCustomer(t.sequelize);
      const reporterToken = await login(t.app, reporter.user.email);
      const otherToken = await login(t.app, other.user.email);

      expect((await http().post(`/api/products/${shop.product.id}/reports`).send({ reason: 'scam' })).status).toBe(401);
      expect((await as(reporterToken)(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'nope' })).status).toBe(400);
      const first = await as(reporterToken)(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'counterfeit', details: 'Fake logo' });
      expect(first.status).toBe(201);
      expect(first.body.data).toMatchObject({ reason: 'counterfeit', status: 'open' });
      expect((await as(reporterToken)(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'scam' })).status).toBe(409);
      await as(otherToken)(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'misleading' });

      const queue = await asAdmin(http().get('/api/admin/products?view=reported'));
      const row = queue.body.data.find((p: any) => p.id === shop.product.id);
      expect(Number(row.open_report_count)).toBe(2);

      const detail = await asAdmin(http().get(`/api/admin/products/${shop.product.id}`));
      expect(detail.body.data.reports.map((r: any) => r.reason).sort()).toEqual(['counterfeit', 'misleading']);
      expect(detail.body.data.reports.find((r: any) => r.reason === 'counterfeit').user.email).toBe(reporter.user.email);

      // Take it down
      expect((await asAdmin(http().post(`/api/admin/products/${shop.product.id}/remove`)).send({})).status).toBe(400);
      const removed = await asAdmin(http().post(`/api/admin/products/${shop.product.id}/remove`)).send({ reason: 'Counterfeit brand' });
      expect(removed.status).toBe(200);
      expect(removed.body.data.removed_reason).toBe('Counterfeit brand');
      expect(removed.body.data.reports.every((r: any) => r.status === 'actioned')).toBe(true);
      expect(await visible(shop)).toBe(false);
      await expect(addToCart(reporter.customer.id, shop)).rejects.toThrow('not available');
      // Hidden products can't be reported
      expect((await as(otherToken)(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'scam' })).status).toBe(404);
      expect((await emails('product.removed')).some((n: any) => n.data.product_name === shop.product.name && n.data.reason === 'Counterfeit brand')).toBe(true);

      // The vendor sees why and can't put it back by publishing
      const vendorToken = await login(t.app, shop.owner.email);
      const own = await as(vendorToken)(http().get(`/api/vendors/${shop.vendor.id}/products/${shop.product.id}`));
      expect(own.body.data).toMatchObject({ removed_reason: 'Counterfeit brand' });
      await as(vendorToken)(http().patch(`/api/vendors/${shop.vendor.id}/products/${shop.product.id}`)).send({ removed_at: null, name: `${shop.product.name} (genuine)` });
      expect(await visible(shop)).toBe(false);

      const asked = await as(vendorToken)(http().post(`/api/vendors/${shop.vendor.id}/products/${shop.product.id}/request-review`));
      expect(asked.status).toBe(200);
      expect((await as(vendorToken)(http().post(`/api/vendors/${shop.vendor.id}/products/${shop.product.id}/request-review`))).status).toBe(400);
      const review = await asAdmin(http().get('/api/admin/products?view=review_requested'));
      expect(review.body.data.map((p: any) => p.id)).toContain(shop.product.id);

      const restored = await asAdmin(http().post(`/api/admin/products/${shop.product.id}/restore`)).send({});
      expect(restored.body.data.removed_at).toBeNull();
      expect(await visible(shop)).toBe(true);

      const history = await asAdmin(http().get(`/api/admin/products/${shop.product.id}/history`));
      expect(history.body.data.map((h: any) => h.action)).toEqual(['product.restore', 'product.review_requested', 'product.remove']);
    });

    it('dismissing closes the reports and leaves the product up', async () => {
      const shop = await makeProduct(t.sequelize);
      const reporter = await makeCustomer(t.sequelize);
      await as(await login(t.app, reporter.user.email))(http().post(`/api/products/${shop.product.id}/reports`)).send({ reason: 'other' });
      const res = await asAdmin(http().post(`/api/admin/products/${shop.product.id}/dismiss-reports`)).send({ reason: 'Looks fine' });
      expect(res.body.data.reports[0]).toMatchObject({ status: 'dismissed', resolution_note: 'Looks fine' });
      expect(await visible(shop)).toBe(true);
      expect((await asAdmin(http().post(`/api/admin/products/${shop.product.id}/dismiss-reports`)).send({})).status).toBe(400);
      const queue = await asAdmin(http().get('/api/admin/products?view=reported'));
      expect(queue.body.data.map((p: any) => p.id)).not.toContain(shop.product.id);
    });

    it("a vendor can't ask for review of a product that is up", async () => {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const res = await as(token)(http().post(`/api/vendors/${shop.vendor.id}/products/${shop.product.id}/request-review`));
      expect(res.status).toBe(400);
    });
  });

  // ---------------- Vendor documents ----------------

  describe('vendor documents', () => {
    it('the owner uploads privately; staff review; a rejected one is replaced', async () => {
      const shop = await makeProduct(t.sequelize);
      await shop.vendor.update({ status: 'pending' });
      const ownerToken = await login(t.app, shop.owner.email);
      const member = await makeMember(t.sequelize, shop.vendor.id, ['product:view', 'finance:view', 'order:update']);
      const memberToken = await login(t.app, member.email);
      const base = `/api/vendors/${shop.vendor.id}/documents`;

      // Only PDFs and images, and a known type
      const txt = await as(ownerToken)(http().post(base)).field('type', 'cac_certificate').attach('file', Buffer.from('hello world, not a pdf'), 'cac.pdf');
      expect(txt.status).toBe(400);
      const badType = await as(ownerToken)(http().post(base)).field('type', 'selfie').attach('file', PDF, 'cac.pdf');
      expect(badType.status).toBe(400);

      const up = await as(ownerToken)(http().post(base)).field('type', 'cac_certificate').attach('file', PDF, '../../etc/CAC Cert.pdf');
      expect(up.status).toBe(201);
      expect(up.body.data).toMatchObject({ type: 'cac_certificate', status: 'submitted', mime_type: 'application/pdf', file_name: 'CAC Cert.pdf' });
      expect(up.body.data.file_key).toBeUndefined();
      const id = up.body.data.id;

      // Not in the public uploads folder, and not served from /uploads
      const row = await m().VendorDocumentModel.findByPk(id);
      expect(fs.existsSync(path.join(process.env.PRIVATE_FILES_DIR!, row.file_key))).toBe(true);
      expect(fs.existsSync(path.join(process.env.MEDIA_LOCAL_DIR!, row.file_key))).toBe(false);
      expect((await http().get(`/uploads/${row.file_key}`)).status).toBe(404);

      // Staff of the business can't see them; nor can anyone else
      expect([403, 404]).toContain((await as(memberToken)(http().get(base))).status);
      expect([403, 404]).toContain((await as(memberToken)(http().get(`${base}/${id}/file`))).status);
      const stranger = await makeCustomer(t.sequelize);
      expect([403, 404]).toContain((await as(await login(t.app, stranger.user.email))(http().get(`${base}/${id}/file`))).status);

      const own = await as(ownerToken)(http().get(`${base}/${id}/file`)).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(own.status).toBe(200);
      expect(own.headers['content-type']).toBe('application/pdf');
      expect(own.headers['cache-control']).toContain('no-store');
      expect(Buffer.compare(own.body, PDF)).toBe(0);

      // Staff
      const list = await asAdmin(http().get(`/api/admin/vendors/${shop.vendor.id}/documents`));
      expect(list.body.data.map((d: any) => d.id)).toEqual([id]);
      const vendorRow = await asAdmin(http().get(`/api/admin/vendors/${shop.vendor.id}`));
      expect(Number(vendorRow.body.data.documents_to_review)).toBe(1);
      const file = await asAdmin(http().get(`/api/admin/vendors/${shop.vendor.id}/documents/${id}/file`));
      expect(file.status).toBe(200);

      expect((await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/documents/${id}/reject`)).send({})).status).toBe(400);
      const rejected = await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/documents/${id}/reject`)).send({ reason: 'Blurry, the RC number is unreadable' });
      expect(rejected.body.data).toMatchObject({ status: 'rejected', review_note: 'Blurry, the RC number is unreadable' });
      expect((await emails('document.rejected')).some((n: any) => n.data.vendor_name === shop.vendor.business_name)).toBe(true);

      // The owner replaces it; the rejected one can go
      const again = await as(ownerToken)(http().post(base)).field('type', 'cac_certificate').attach('file', PNG, 'cac.png');
      expect(again.body.data.mime_type).toBe('image/png');
      expect((await as(ownerToken)(http().delete(`${base}/${id}`))).status).toBe(200);
      expect(fs.existsSync(path.join(process.env.PRIVATE_FILES_DIR!, row.file_key))).toBe(false);

      const accepted = await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/documents/${again.body.data.id}/accept`)).send({});
      expect(accepted.body.data.status).toBe('accepted');
      expect((await as(ownerToken)(http().delete(`${base}/${again.body.data.id}`))).status).toBe(409);

      // The owner sees their tax details and why the business was rejected
      await as(ownerToken)(http().patch(`/api/vendors/${shop.vendor.id}`)).send({ tax_id: 'TIN-1', registration_number: 'RC-2' });
      await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/reject`)).send({ reason: 'CAC name does not match' });
      const ownProfile = await as(ownerToken)(http().get(`/api/vendors/${shop.vendor.id}/profile`));
      expect(ownProfile.body.data).toMatchObject({ status: 'rejected', status_reason: 'CAC name does not match', tax_id: 'TIN-1', registration_number: 'RC-2' });

      // Then verify the business
      const verified = await asAdmin(http().post(`/api/admin/vendors/${shop.vendor.id}/verify`)).send({});
      expect(verified.body.data.status).toBe('active');
      const history = await asAdmin(http().get(`/api/admin/vendors/${shop.vendor.id}/history`));
      expect(history.body.data.map((h: any) => h.action)).toEqual(['vendor.verify', 'vendor.reject', 'vendor.document_accept', 'vendor.document_reject']);
    });

    it('lists vendors of every status, searchable, with counts', async () => {
      const shop = await makeProduct(t.sequelize);
      const all = await asAdmin(http().get(`/api/admin/vendors?status=all&search=${encodeURIComponent(shop.vendor.slug)}`));
      expect(all.status).toBe(200);
      expect(all.body.data).toHaveLength(1);
      expect(all.body.data[0]).toMatchObject({ id: shop.vendor.id, status: 'active' });
      expect(Number(all.body.data[0].product_count)).toBe(1);
      expect(Number(all.body.data[0].store_count)).toBe(1);
    });
  });
});
