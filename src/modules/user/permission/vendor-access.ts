import { Op } from 'sequelize';
import { PermissionModel } from 'src/infrastructure/database/models/permission.model';
import { RoleModel } from 'src/infrastructure/database/models/role.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';
import { OWNER_ROLE_ID } from './permissions.guard';

/** What a user may do in a vendor, as PermissionsGuard decides it. */
export interface VendorAccess {
  /** Owners pass every check, including owner-only writes. */
  is_owner: boolean;
  /** Role name, e.g. vendor_owner, store_manager; null if owner by record only. */
  role: string | null;
  /** Permission names granted to a non-owner member (owners: empty, they need none). */
  permissions: string[];
}

/**
 * Access per vendor for one user, so clients can show only what will work.
 * The guard still decides every request; this only describes it.
 */
export async function vendorAccess(
  userId: number,
  vendors: Array<{ id: number; user_id: number | null }>,
): Promise<Map<number, VendorAccess>> {
  const ids = vendors.map((v) => v.id);
  const memberships = ids.length
    ? await UserVendorRoleModel.findAll({
        where: { user_id: userId, vendor_id: { [Op.in]: ids } },
        include: [
          { model: RoleModel, attributes: ['name'] },
          { model: PermissionModel, through: { attributes: [] }, attributes: ['name'] },
        ],
      })
    : [];
  const access = new Map<number, VendorAccess>();
  for (const v of vendors) {
    const mine = memberships.filter((m) => m.vendor_id === v.id);
    const isOwner = v.user_id === userId || mine.some((m) => m.role_id === OWNER_ROLE_ID);
    access.set(v.id, {
      is_owner: isOwner,
      role: mine[0]?.role?.name ?? null,
      permissions: isOwner
        ? []
        : [...new Set(mine.flatMap((m) => (m.permissions ?? []).map((p) => p.name)))].sort(),
    });
  }
  return access;
}
