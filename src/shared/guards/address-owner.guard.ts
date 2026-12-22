import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Op } from 'sequelize';
import { AddressModel } from 'src/infrastructure/database/models/address.model';
import { CustomerModel } from 'src/infrastructure/database/models/customer.model';
import { StoreModel } from 'src/infrastructure/database/models/store.model';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';
import { AddressableTypeEnum } from 'src/shared/enums';
import { OWNER_ROLE_ID } from 'src/modules/user/permission/permissions.guard';

/**
 * The `:id` route parameter must be an address the caller controls:
 * - a customer address belonging to the caller's own customer record, or
 * - a store address of a vendor the caller owns (owner, or owner role on it).
 * Anything else gets 404. Must run after an authentication guard.
 */
@Injectable()
export class AddressOwnerGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const userId: number | undefined = req.user?.id;
    if (!userId) throw new UnauthorizedException('Authentication required');

    const id = Number(req.params?.id);
    const address = Number.isInteger(id)
      ? await AddressModel.findByPk(id, {
        attributes: ['id', 'addressable_id', 'addressable_type'],
      })
      : null;
    if (address && (await ownsAddress(userId, address))) return true;
    throw new NotFoundException('Address not found');
  }
}

async function ownsAddress(userId: number, address: AddressModel): Promise<boolean> {
  if (address.addressable_type === AddressableTypeEnum.CUSTOMER) {
    const customer = await CustomerModel.findByPk(address.addressable_id, {
      attributes: ['id', 'user_id'],
    });
    return customer?.user_id === userId;
  }

  if (address.addressable_type === AddressableTypeEnum.STORE) {
    const store = await StoreModel.findByPk(address.addressable_id, {
      attributes: ['id', 'vendor_id'],
    });
    if (!store) return false;
    const vendor = await VendorModel.findByPk(store.vendor_id, {
      attributes: ['id', 'user_id'],
    });
    if (vendor?.user_id === userId) return true;
    const ownerRole = await UserVendorRoleModel.count({
      where: {
        user_id: userId,
        vendor_id: store.vendor_id,
        role_id: { [Op.eq]: OWNER_ROLE_ID },
      },
    });
    return ownerRole > 0;
  }
  return false;
}
