import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { CustomerModel } from 'src/infrastructure/database/models/customer.model';

/**
 * The `:customerId` route parameter must be the caller's own customer record.
 * Other customers' ids get 404 so their existence is not revealed.
 * Must run after an authentication guard.
 */
@Injectable()
export class CustomerOwnerGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const userId = req.user?.id;
    if (!userId) throw new UnauthorizedException('Authentication required');

    const customerId = Number(req.params?.customerId);
    const customer = Number.isInteger(customerId)
      ? await CustomerModel.findByPk(customerId, { attributes: ['id', 'user_id'] })
      : null;
    if (!customer || customer.user_id !== userId) {
      throw new NotFoundException('Customer not found');
    }
    return true;
  }
}
