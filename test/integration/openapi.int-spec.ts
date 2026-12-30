import { startTestApp, TestApp } from './app';
import { buildOpenApiDocument } from 'src/openapi';

describe('OpenAPI contract', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  it('documents the v1 API with client-key and bearer authentication', () => {
    const doc = buildOpenApiDocument(t.app);
    const paths = Object.keys(doc.paths);
    expect(paths.length).toBeGreaterThan(50);
    expect(paths.every((p) => p.startsWith('/api/v1/'))).toBe(true);
    for (const p of ['/api/v1/products', '/api/v1/auth/login', '/api/v1/orders/checkout/from-cart',
      '/api/v1/vendors/{vendorId}/api-clients', '/api/v1/api-clients/current']) {
      expect([p, paths.includes(p)]).toEqual([p, true]);
    }
    // Staff-only operations are only in the internal document
    expect(paths.includes('/api/v1/admin/api-clients')).toBe(false);
    expect(Object.keys(buildOpenApiDocument(t.app, { audience: 'internal' }).paths)).toContain('/api/v1/admin/api-clients');
    expect(doc.components?.securitySchemes).toMatchObject({
      'client-key': { type: 'apiKey', in: 'header', name: 'X-Client-Key' },
      bearer: { type: 'http', scheme: 'bearer' },
    });
    expect(doc.security).toEqual([{ 'client-key': [] }]);
  });
});
