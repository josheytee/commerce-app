import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { buildOpenApiDocument } from 'src/openapi';
import { setupDeveloperPortal } from 'src/developer-portal/portal';
import { RECORDED_EXAMPLES } from 'src/developer-portal/recorded-examples';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

function operations(doc: any) {
  const out: Array<{ method: string; path: string; op: any }> = [];
  for (const [path, item] of Object.entries<any>(doc.paths)) {
    for (const m of METHODS)
      if (item[m]) out.push({ method: m, path, op: item[m] });
  }
  return out;
}

/** A concrete URL for a documented path: every parameter becomes 1. */
const concrete = (path: string) => path.replace(/\{[^}]+\}/g, '1');

describe('Developer Portal', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let publicDoc: any;
  let internalDoc: any;

  beforeAll(async () => {
    t = await startTestApp({
      beforeInit: (app) => setupDeveloperPortal(app, buildOpenApiDocument(app)),
    });
    http = () => request(t.app.getHttpServer()) as any;
    publicDoc = buildOpenApiDocument(t.app);
    internalDoc = buildOpenApiDocument(t.app, { audience: 'internal' });
  });
  afterAll(async () => {
    delete process.env.REQUIRE_CLIENT_KEY;
    await t?.close();
  });

  describe('OpenAPI document', () => {
    it('publishes no staff-only operation; each one states its access', () => {
      const ops = operations(publicDoc);
      expect(ops.length).toBeGreaterThan(150);
      for (const { path, op } of ops) {
        expect([path, op['x-ojalanta-access']?.audience]).not.toEqual([
          path,
          'staff',
        ]);
        expect(path.includes('/admin/')).toBe(false);
        expect(op.description).toMatch(/\*\*Access:\*\*/);
        expect(op.responses['429']).toBeDefined();
      }
      const internal = operations(internalDoc);
      const staff = internal.filter(
        (o) => o.op['x-ojalanta-access'].audience === 'staff',
      );
      expect(staff.length).toBeGreaterThan(50);
      expect(internal.length).toBe(ops.length + staff.length);
    });

    it('groups tags into the documentation sections, and defines the error shape', () => {
      const groups = publicDoc['x-tagGroups'].map((g: any) => g.name);
      expect(groups).toEqual(
        expect.arrayContaining([
          'Products and variants',
          'Carts and orders',
          'Balances and settlements',
          'Reviews and ratings',
        ]),
      );
      const grouped = new Set(
        publicDoc['x-tagGroups'].flatMap((g: any) => g.tags),
      );
      for (const { op } of operations(publicDoc))
        for (const tag of op.tags) expect(grouped.has(tag)).toBe(true);
      expect(publicDoc.components.schemas.ErrorResponse.required).toEqual([
        'success',
        'message',
        'errorCode',
        'meta',
      ]);
    });

    it('attaches every recorded example to an operation that exists', () => {
      const byId = new Map(
        operations(publicDoc).map((o) => [o.op.operationId, o.op]),
      );
      for (const [id, ex] of Object.entries(RECORDED_EXAMPLES)) {
        const op = byId.get(id);
        expect([id, !!op]).toEqual([id, true]);
        expect(
          op.responses[ex.status].content['application/json'].examples.recorded
            .value,
        ).toEqual(ex.value);
      }
    });

    it('documented sign-in requirements match the server: signed-in operations refuse anonymous calls', async () => {
      const wrong: string[] = [];
      for (const { method, path, op } of operations(publicDoc)) {
        const access = op['x-ojalanta-access'];
        if (!access.bearer) continue;
        // Guards run before any handler, so nothing is changed
        const res = await (http() as any)[method](concrete(path));
        if (res.status !== 401)
          wrong.push(`${method.toUpperCase()} ${path} → ${res.status}`);
      }
      expect(wrong).toEqual([]);
    });

    it('documented public reads answer without signing in', async () => {
      const wrong: string[] = [];
      for (const { method, path, op } of operations(publicDoc)) {
        if (method !== 'get' || op['x-ojalanta-access'].bearer) continue;
        if (path === '/api/v1/api-clients/current') continue; // needs a key, by design (tested below)
        const res = await http().get(concrete(path));
        if (res.status === 401 || res.status === 403)
          wrong.push(`GET ${path} → ${res.status}`);
      }
      expect(wrong).toEqual([]);
    });

    it('staff-only operations stay closed to signed-in users who are not staff', async () => {
      const user = await makeCustomer(t.sequelize);
      const token = await login(t.app, user.user.email);
      const open: string[] = [];
      for (const { method, path, op } of operations(internalDoc)) {
        if (op['x-ojalanta-access'].audience !== 'staff') continue;
        const res = await (http() as any)
          [method](concrete(path))
          .set('Authorization', `Bearer ${token}`);
        if (res.status !== 403 && res.status !== 401)
          open.push(`${method.toUpperCase()} ${path} → ${res.status}`);
      }
      expect(open).toEqual([]);
    });
  });

  describe('portal', () => {
    it('serves the portal with a same-origin-only content policy', async () => {
      const res = await http().get('/developers');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('/developers/assets/app.js');
      const csp = res.headers['content-security-policy'];
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toMatch(/https?:\/\//);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('routes pages to the app, files to files, and a missing file to 404', async () => {
      for (const path of [
        '/developers/guides/authentication',
        '/developers/playground',
        '/developers/reference/tag/x',
      ]) {
        const res = await http().get(path);
        expect([path, res.status]).toEqual([path, 200]);
        expect(res.text).toContain('<main id="main"');
      }
      const lib = await http().get('/developers/assets/lib.js');
      expect(lib.status).toBe(200);
      expect(lib.headers['content-type']).toMatch(/javascript/);
      expect(
        (await http().get('/developers/vendor/scalar/standalone.js')).status,
      ).toBe(200);
      expect((await http().get('/developers/assets/nope.js')).status).toBe(404);
    });

    it('publishes the public OpenAPI document, and Swagger UI shows the same', async () => {
      const spec = await http().get('/developers/openapi.json');
      expect(spec.status).toBe(200);
      expect(Object.keys(spec.body.paths)).toEqual(
        Object.keys(publicDoc.paths),
      );
      expect(JSON.stringify(spec.body)).not.toContain('/api/v1/admin/');
    });

    it('needs no client key, even where the API requires one', async () => {
      process.env.REQUIRE_CLIENT_KEY = 'true';
      try {
        expect((await http().get('/developers')).status).toBe(200);
        expect((await http().get('/developers/openapi.json')).status).toBe(200);
        expect((await http().get('/api/v1/categories')).status).toBe(401);
      } finally {
        delete process.env.REQUIRE_CLIENT_KEY;
      }
    });
  });

  describe('keys from the portal', () => {
    async function vendorClient() {
      const shop = await makeProduct(t.sequelize);
      const token = await login(t.app, shop.owner.email);
      const res = await http()
        .post(`/api/v1/vendors/${shop.vendor.id}/api-clients`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Portal test',
          allowed_origins: ['https://shop.example.com'],
        });
      expect(res.status).toBe(201);
      return { shop, client: res.body.data };
    }

    it('GET /api-clients/current says which client a key belongs to, and nothing secret', async () => {
      const { shop, client } = await vendorClient();
      const res = await http()
        .get('/api/v1/api-clients/current')
        .set('X-Client-Key', client.publishable_key);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        name: 'Portal test',
        kind: 'publishable',
        vendor: {
          id: shop.vendor.id,
          name: shop.vendor.business_name,
          slug: shop.vendor.slug,
        },
        rate_limit_per_minute: expect.any(Number),
      });
      expect(JSON.stringify(res.body)).not.toMatch(
        /secret_key|allowed_origins|sk_/,
      );

      const server = await http()
        .get('/api/v1/api-clients/current')
        .set('X-Client-Key', client.secret_key);
      expect(server.body.data.kind).toBe('secret');

      const none = await http().get('/api/v1/api-clients/current');
      expect(none.status).toBe(401);
      expect(none.body.errorCode).toBe('CLIENT_KEY_REQUIRED');
      const bad = await http()
        .get('/api/v1/api-clients/current')
        .set('X-Client-Key', 'pk_doesnotexist0000000000');
      expect(bad.status).toBe(401);
      expect(bad.body.errorCode).toBe('INVALID_CLIENT_KEY');
    });

    it("accepts a publishable key from the API's own pages, never a secret key, and other origins stay refused", async () => {
      const { client } = await vendorClient();
      const call = (key: string, origin: string) =>
        http()
          .get('/api/v1/categories')
          .set('Host', 'api.ojalanta.test')
          .set('Origin', origin)
          .set('X-Client-Key', key);

      expect(
        (await call(client.publishable_key, 'https://api.ojalanta.test'))
          .status,
      ).toBe(200);
      const other = await call(
        client.publishable_key,
        'https://evil.example.com',
      );
      expect(other.status).toBe(403);
      expect(other.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
      // A look-alike host is another origin
      expect(
        (
          await call(
            client.publishable_key,
            'https://api.ojalanta.test.evil.com',
          )
        ).status,
      ).toBe(403);
      const secret = await call(client.secret_key, 'https://api.ojalanta.test');
      expect(secret.status).toBe(403);
      expect(secret.body.errorCode).toBe('SECRET_KEY_IN_BROWSER');
    });
  });
});
