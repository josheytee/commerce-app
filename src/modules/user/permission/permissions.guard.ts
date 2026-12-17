import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { IS_PUBLIC_KEY } from 'src/modules/auth/decorators/public.decorator';
import {
  DEFAULT_VENDOR_SCOPE,
  OWNED_CHILDREN_KEY,
  ScopedEntity,
  VENDOR_SCOPE_KEY,
  VendorScopeOptions,
} from './vendor-scope.decorator';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { StoreModel } from 'src/infrastructure/database/models/store.model';
import { ProductModel } from 'src/infrastructure/database/models/product.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';
import { PermissionModel } from 'src/infrastructure/database/models/permission.model';

/**
 * The vendor_owner role, id 10 in 20260302000002-role-data. Holding it for a
 * vendor grants every permission on that vendor only.
 */
export const OWNER_ROLE_ID = 10;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Vendor-scoped authorization. Runs after an authentication guard.
 *
 * - @Public() routes pass.
 * - Routes that identify a vendor (see @VendorScope, default `:vendorId`):
 *   the caller must own that vendor or hold a role on it. Roles and
 *   permissions on *other* vendors never count. Non-members get 404 so vendor
 *   existence is not leaked.
 *   - Owners (vendors.user_id, or the owner role on this vendor) pass.
 *   - Members need every @Permissions(...) listed; with none listed, members
 *     may only read (GET/HEAD) and writes are owner-only.
 *   - `:storeId` and any @OwnedChildren params must belong to that vendor.
 * - Routes that identify no vendor: an authenticated user passes unless the
 *   route lists @Permissions, which then cannot be satisfied (403).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(private readonly reflector: Reflector) { }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];

    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const userId: number | undefined = req.user?.id;
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }

    const required =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ??
      [];
    const scope =
      this.reflector.getAllAndOverride<VendorScopeOptions>(
        VENDOR_SCOPE_KEY,
        targets,
      ) ?? DEFAULT_VENDOR_SCOPE;

    const rawId = req.params?.[scope.param];
    if (rawId === undefined) {
      if (required.length) {
        this.logger.warn(
          `Route ${req.method} ${req.url} requires ${required} but identifies no vendor`,
        );
        throw new ForbiddenException('You do not have the required permissions');
      }
      return true;
    }

    const vendorId = await this.resolveVendorId(
      scope.from,
      parseId(rawId, scope.param),
    );
    const vendor = await VendorModel.findByPk(vendorId, {
      attributes: ['id', 'user_id'],
    });
    if (!vendor) throw new NotFoundException('Vendor not found');

    await this.assertChildrenBelong(req.params, vendorId, targets, scope);

    if (vendor.user_id === userId) return true;

    const membership = await UserVendorRoleModel.findOne({
      where: { user_id: userId, vendor_id: vendorId },
      include: [
        { model: PermissionModel, through: { attributes: [] }, attributes: ['name'] },
      ],
    });
    if (!membership) {
      // Same response as a missing vendor: do not reveal it exists.
      throw new NotFoundException('Vendor not found');
    }
    if (membership.role_id === OWNER_ROLE_ID) return true;

    if (!required.length) {
      if (SAFE_METHODS.has(req.method)) return true;
      throw new ForbiddenException('Only the vendor owner can do this');
    }

    const granted = new Set(
      (membership.permissions ?? []).map((p) => p.name),
    );
    if (required.every((p) => granted.has(p))) return true;

    this.logger.warn(
      `User ${userId} lacks ${required} on vendor ${vendorId}`,
    );
    throw new ForbiddenException(
      'You do not have the required permissions: ' + required.join(', '),
    );
  }

  private async resolveVendorId(from: ScopedEntity, id: number): Promise<number> {
    if (from === 'vendor') return id;
    const row = await findScoped(from, id);
    if (!row) throw new NotFoundException(`${capitalize(from)} not found`);
    return row.vendor_id;
  }

  private async assertChildrenBelong(
    params: Record<string, string>,
    vendorId: number,
    targets: any[],
    scope: VendorScopeOptions,
  ) {
    const children = [
      ...(this.reflector.getAllAndOverride<VendorScopeOptions[]>(
        OWNED_CHILDREN_KEY,
        targets,
      ) ?? []),
    ];
    if (params?.storeId !== undefined && scope.param !== 'storeId') {
      children.push({ from: 'store', param: 'storeId' });
    }

    for (const child of children) {
      const raw = params?.[child.param];
      if (raw === undefined || child.from === 'vendor') continue;
      const row = await findScoped(child.from, parseId(raw, child.param));
      if (!row || row.vendor_id !== vendorId) {
        throw new NotFoundException(`${capitalize(child.from)} not found`);
      }
    }
  }
}

async function findScoped(
  entity: Exclude<ScopedEntity, 'vendor'>,
  id: number,
): Promise<{ vendor_id: number } | null> {
  const model: any = entity === 'store' ? StoreModel : ProductModel;
  return model.findByPk(id, { attributes: ['id', 'vendor_id'] });
}

function parseId(raw: string, param: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new BadRequestException(`Invalid ${param}`);
  }
  return id;
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
