import {
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PlatformAdminGuard } from './platform-admin.guard';
import { CustomerOwnerGuard } from './customer-owner.guard';
import { AddressOwnerGuard } from './address-owner.guard';
import { CustomerModel } from 'src/infrastructure/database/models/customer.model';
import { AddressModel } from 'src/infrastructure/database/models/address.model';
import { StoreModel } from 'src/infrastructure/database/models/store.model';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';

function ctx(userId: number | undefined, params: Record<string, string> = {}) {
  const req = { user: userId ? { id: userId } : undefined, params };
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

describe('PlatformAdminGuard', () => {
  const original = process.env.PLATFORM_ADMIN_USER_IDS;
  afterEach(() => (process.env.PLATFORM_ADMIN_USER_IDS = original));
  const guard = new PlatformAdminGuard();

  it('is closed to everyone when PLATFORM_ADMIN_USER_IDS is unset', () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    expect(() => guard.canActivate(ctx(1))).toThrow(ForbiddenException);
  });

  it('allows only listed user ids', () => {
    process.env.PLATFORM_ADMIN_USER_IDS = '3, 7';
    expect(guard.canActivate(ctx(7))).toBe(true);
    expect(() => guard.canActivate(ctx(8))).toThrow(ForbiddenException);
  });

  it('requires authentication', () => {
    expect(() => guard.canActivate(ctx(undefined))).toThrow(UnauthorizedException);
  });
});

describe('CustomerOwnerGuard', () => {
  const guard = new CustomerOwnerGuard();
  beforeEach(() => {
    jest.spyOn(CustomerModel, 'findByPk').mockImplementation(async (id: any) =>
      (({ 4: { id: 4, user_id: 40 } }) as any)[id] ?? null,
    );
  });
  afterEach(() => jest.restoreAllMocks());

  it("allows the caller's own customer id", async () => {
    await expect(guard.canActivate(ctx(40, { customerId: '4' }))).resolves.toBe(true);
  });

  it("returns 404 for someone else's customer id", async () => {
    await expect(guard.canActivate(ctx(41, { customerId: '4' }))).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AddressOwnerGuard', () => {
  const guard = new AddressOwnerGuard();
  beforeEach(() => {
    jest.spyOn(AddressModel, 'findByPk').mockImplementation(async (id: any) =>
      (({
        1: { id: 1, addressable_type: 'customer', addressable_id: 4 },
        2: { id: 2, addressable_type: 'store', addressable_id: 5 },
      }) as any)[id] ?? null,
    );
    jest.spyOn(CustomerModel, 'findByPk').mockResolvedValue({ id: 4, user_id: 40 } as any);
    jest.spyOn(StoreModel, 'findByPk').mockResolvedValue({ id: 5, vendor_id: 9 } as any);
    jest.spyOn(VendorModel, 'findByPk').mockResolvedValue({ id: 9, user_id: 90 } as any);
    jest.spyOn(UserVendorRoleModel, 'count').mockResolvedValue(0 as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('allows a customer their own address only', async () => {
    await expect(guard.canActivate(ctx(40, { id: '1' }))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(41, { id: '1' }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it("allows a store address only to the store's vendor owner", async () => {
    await expect(guard.canActivate(ctx(90, { id: '2' }))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(40, { id: '2' }))).rejects.toBeInstanceOf(NotFoundException);
  });
});
