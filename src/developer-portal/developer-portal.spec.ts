import { accessOf, describeAccess } from './api-access';
import { displayTag, tagGroups } from './sections';
import { PORTAL_CSP, portalHeaders } from './portal';
import { isOwnOrigin } from 'src/modules/api-clients/client-key.middleware';
import { DEFAULT_VENDOR_SCOPE } from 'src/modules/user/permission/vendor-scope.decorator';

const handler = (
  guards: string[],
  extra: Partial<{ isPublic: boolean; permissions: string[] }> = {},
) => ({
  guards,
  isPublic: false,
  permissions: [],
  scope: DEFAULT_VENDOR_SCOPE,
  ...extra,
});

describe('api access, from guards', () => {
  it('no guards, or @Public: public', () => {
    expect(accessOf(handler([]), 'get', '/api/v1/products').audience).toBe(
      'public',
    );
    expect(
      accessOf(
        handler(['TokenAuthGuard'], { isPublic: true }),
        'get',
        '/api/v1/x',
      ).bearer,
    ).toBe(false);
    expect(accessOf(undefined, 'get', '/api/v1/x').audience).toBe('public');
  });

  it('staff guards, or an /admin/ path: staff (even if marked public)', () => {
    expect(
      accessOf(
        handler(['TokenAuthGuard', 'PlatformAdminGuard']),
        'get',
        '/api/v1/roles',
      ).audience,
    ).toBe('staff');
    expect(
      accessOf(handler(['AdminJwtGuard']), 'get', '/api/v1/x').audience,
    ).toBe('staff');
    expect(
      accessOf(handler([], { isPublic: true }), 'get', '/api/v1/admin/things')
        .audience,
    ).toBe('staff');
  });

  it('vendor routes: permissions, and owner-only writes', () => {
    const read = accessOf(
      handler(['TokenAuthGuard', 'PermissionsGuard'], {
        permissions: ['order:view'],
      }),
      'get',
      '/api/v1/vendors/{vendorId}/orders',
    );
    expect(read).toEqual({
      audience: 'vendor',
      bearer: true,
      permissions: ['order:view'],
      ownerOnly: false,
      vendorParam: 'vendorId',
    });
    const write = accessOf(
      handler(['TokenAuthGuard', 'PermissionsGuard']),
      'post',
      '/api/v1/vendors/{vendorId}/payouts',
    );
    expect(write.ownerOnly).toBe(true);
    const memberRead = accessOf(
      handler(['TokenAuthGuard', 'PermissionsGuard']),
      'get',
      '/api/v1/vendors/{vendorId}/riders',
    );
    expect(memberRead.ownerOnly).toBe(false);
  });

  it('PermissionsGuard on a route naming no vendor: any signed-in user', () => {
    expect(
      accessOf(handler(['PermissionsGuard']), 'get', '/api/v1/vendors')
        .audience,
    ).toBe('user');
  });

  it('customer guards: customer; a token guard alone: user', () => {
    expect(
      accessOf(
        handler(['TokenAuthGuard', 'CustomerOwnerGuard']),
        'get',
        '/api/v1/customers/{customerId}',
      ).audience,
    ).toBe('customer');
    expect(
      accessOf(handler(['AddressOwnerGuard']), 'get', '/api/v1/addresses/{id}')
        .bearer,
    ).toBe(true);
    expect(
      accessOf(handler(['TokenAuthGuard']), 'get', '/api/v1/cart').audience,
    ).toBe('user');
  });

  it('describes each rule in a sentence', () => {
    expect(describeAccess(accessOf(handler([]), 'get', '/x'))).toBe(
      'No sign-in needed.',
    );
    expect(
      describeAccess(
        accessOf(
          handler(['TokenAuthGuard', 'PermissionsGuard'], {
            permissions: ['finance:view'],
          }),
          'get',
          '/api/v1/vendors/{vendorId}/balance',
        ),
      ),
    ).toContain('`finance:view`');
    expect(
      describeAccess(
        accessOf(
          handler(['TokenAuthGuard', 'PermissionsGuard']),
          'put',
          '/api/v1/vendors/{vendorId}/payout-account',
        ),
      ),
    ).toMatch(/owner/);
  });
});

describe('sections', () => {
  it('tidies tag names', () => {
    expect(displayTag('Vendor · Orders')).toBe('Vendor - Orders');
    expect(displayTag('StoreFront - Products')).toBe('Storefront - Products');
    expect(displayTag('Customers')).toBe('Customers');
  });

  it('groups present tags in section order; unknown ones under More', () => {
    const groups = tagGroups([
      'Vendor - Orders',
      'Storefront - Products',
      'Something new',
    ]);
    expect(groups).toEqual([
      { name: 'Products and variants', tags: ['Storefront - Products'] },
      { name: 'Carts and orders', tags: ['Vendor - Orders'] },
      { name: 'More', tags: ['Something new'] },
    ]);
  });
});

describe('portal security headers', () => {
  it('allows only its own origin and cannot be framed', () => {
    expect(PORTAL_CSP).toContain("default-src 'self'");
    expect(PORTAL_CSP).toContain("script-src 'self'");
    expect(PORTAL_CSP).not.toContain('unsafe-eval');
    expect(PORTAL_CSP).toContain("connect-src 'self'");
    expect(PORTAL_CSP).toContain("frame-ancestors 'none'");
    expect(PORTAL_CSP).not.toMatch(/https?:/);
  });

  it('sets the headers on every portal response', () => {
    const headers: Record<string, string> = {};
    const next = jest.fn();
    portalHeaders(
      {} as any,
      { setHeader: (k: string, v: string) => (headers[k] = v) } as any,
      next,
    );
    expect(headers['Content-Security-Policy']).toBe(PORTAL_CSP);
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(next).toHaveBeenCalled();
  });
});

describe("the API's own origin (portal requests)", () => {
  it('matches host and port exactly', () => {
    expect(isOwnOrigin('https://api.ojalanta.com', 'api.ojalanta.com')).toBe(
      true,
    );
    expect(isOwnOrigin('http://localhost:3000', 'localhost:3000')).toBe(true);
    expect(isOwnOrigin('http://localhost:3001', 'localhost:3000')).toBe(false);
    expect(
      isOwnOrigin('https://api.ojalanta.com.evil.com', 'api.ojalanta.com'),
    ).toBe(false);
    expect(isOwnOrigin('https://evil.com', 'api.ojalanta.com')).toBe(false);
    expect(isOwnOrigin('null', 'api.ojalanta.com')).toBe(false);
    expect(isOwnOrigin('https://api.ojalanta.com', undefined)).toBe(false);
  });
});
