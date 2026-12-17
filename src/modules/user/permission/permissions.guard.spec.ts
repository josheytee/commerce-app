import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OWNER_ROLE_ID, PermissionsGuard } from './permissions.guard';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { IS_PUBLIC_KEY } from 'src/modules/auth/decorators/public.decorator';
import { OWNED_CHILDREN_KEY, VENDOR_SCOPE_KEY } from './vendor-scope.decorator';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { StoreModel } from 'src/infrastructure/database/models/store.model';
import { ProductModel } from 'src/infrastructure/database/models/product.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';

const OWNER = 10;
const MEMBER = 20;
const STRANGER = 30;

// Vendor 1 is owned by OWNER, vendor 2 by someone else.
const vendors = { 1: { id: 1, user_id: OWNER }, 2: { id: 2, user_id: 99 } };
const stores = { 5: { id: 5, vendor_id: 1 }, 6: { id: 6, vendor_id: 2 } };
const products = { 7: { id: 7, vendor_id: 1 }, 8: { id: 8, vendor_id: 2 } };
// MEMBER has product:update on vendor 1 and is owner-role on vendor 2.
const memberships = [
  { user_id: MEMBER, vendor_id: 1, role_id: 2, permissions: [{ name: 'product:update' }] },
  { user_id: MEMBER, vendor_id: 2, role_id: OWNER_ROLE_ID, permissions: [] },
];

function ctx(opts: {
  userId?: number;
  method?: string;
  params?: Record<string, string>;
  meta?: Record<string, unknown>;
}) {
  const req = {
    user: opts.userId ? { id: opts.userId } : undefined,
    method: opts.method ?? 'GET',
    url: '/test',
    params: opts.params ?? {},
  };
  const meta = opts.meta ?? {};
  const reflector = {
    getAllAndOverride: (key: string) => meta[key],
    get: (key: string) => meta[key],
  } as unknown as Reflector;
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { guard: new PermissionsGuard(reflector), context };
}

async function run(opts: Parameters<typeof ctx>[0]) {
  const { guard, context } = ctx(opts);
  return guard.canActivate(context);
}

describe('PermissionsGuard (vendor-scoped)', () => {
  beforeEach(() => {
    jest.spyOn(VendorModel, 'findByPk').mockImplementation(async (id: any) => (vendors[id] ?? null) as any);
    jest.spyOn(StoreModel, 'findByPk').mockImplementation(async (id: any) => (stores[id] ?? null) as any);
    jest.spyOn(ProductModel, 'findByPk').mockImplementation(async (id: any) => (products[id] ?? null) as any);
    jest.spyOn(UserVendorRoleModel, 'findOne').mockImplementation(async (opts: any) => {
      const { user_id, vendor_id } = opts.where;
      return (memberships.find((m) => m.user_id === user_id && m.vendor_id === vendor_id) ?? null) as any;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('lets @Public routes through without a user', async () => {
    await expect(run({ meta: { [IS_PUBLIC_KEY]: true } })).resolves.toBe(true);
  });

  it('rejects unauthenticated requests', async () => {
    await expect(run({ params: { vendorId: '1' } })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows the vendor owner, including writes', async () => {
    await expect(run({ userId: OWNER, method: 'DELETE', params: { vendorId: '1' } })).resolves.toBe(true);
  });

  it('hides vendors from users with no role on them (404, not 403)', async () => {
    await expect(run({ userId: STRANGER, params: { vendorId: '1' } })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not let an owner role on one vendor unlock another vendor', async () => {
    // MEMBER is owner-role on vendor 2 but only has product:update on vendor 1.
    await expect(
      run({ userId: MEMBER, method: 'DELETE', params: { vendorId: '1' }, meta: { [PERMISSIONS_KEY]: ['product:delete'] } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('grants members the permissions they hold on this vendor', async () => {
    await expect(
      run({ userId: MEMBER, method: 'PATCH', params: { vendorId: '1' }, meta: { [PERMISSIONS_KEY]: ['product:update'] } }),
    ).resolves.toBe(true);
  });

  it('lets members read but not write when a route lists no permissions', async () => {
    await expect(run({ userId: MEMBER, method: 'GET', params: { vendorId: '1' } })).resolves.toBe(true);
    await expect(run({ userId: MEMBER, method: 'PATCH', params: { vendorId: '1' } })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('treats the owner role as owner on that vendor', async () => {
    await expect(run({ userId: MEMBER, method: 'DELETE', params: { vendorId: '2' } })).resolves.toBe(true);
  });

  it('rejects a :storeId that belongs to a different vendor', async () => {
    await expect(run({ userId: OWNER, params: { vendorId: '1', storeId: '6' } })).rejects.toBeInstanceOf(NotFoundException);
    await expect(run({ userId: OWNER, params: { vendorId: '1', storeId: '5' } })).resolves.toBe(true);
  });

  it('checks @OwnedChildren params against the vendor', async () => {
    const meta = { [OWNED_CHILDREN_KEY]: [{ from: 'product', param: 'id' }] };
    await expect(run({ userId: OWNER, method: 'PATCH', params: { vendorId: '1', id: '8' }, meta })).rejects.toBeInstanceOf(NotFoundException);
    await expect(run({ userId: OWNER, method: 'PATCH', params: { vendorId: '1', id: '7' }, meta })).resolves.toBe(true);
  });

  it('resolves the vendor through @VendorScope(product)', async () => {
    const meta = { [VENDOR_SCOPE_KEY]: { from: 'product', param: 'id' } };
    await expect(run({ userId: OWNER, method: 'POST', params: { id: '7' }, meta })).resolves.toBe(true);
    await expect(run({ userId: OWNER, method: 'POST', params: { id: '8' }, meta })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses routes that require permissions but identify no vendor', async () => {
    await expect(run({ userId: OWNER, meta: { [PERMISSIONS_KEY]: ['store:create'] } })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets authenticated users through routes with no vendor and no permissions (e.g. POST /vendors)', async () => {
    await expect(run({ userId: STRANGER, method: 'POST' })).resolves.toBe(true);
  });

  it('rejects malformed ids', async () => {
    await expect(run({ userId: OWNER, params: { vendorId: 'abc' } })).rejects.toBeInstanceOf(BadRequestException);
  });
});
