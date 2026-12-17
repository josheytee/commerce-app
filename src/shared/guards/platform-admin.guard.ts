import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

/**
 * Platform (marketplace operator) admin check. Stopgap until a real admin
 * role exists: admins are the user ids listed in PLATFORM_ADMIN_USER_IDS
 * (comma-separated). With the variable unset, nobody is an admin and these
 * routes are closed. Must run after an authentication guard.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const userId = ctx.switchToHttp().getRequest().user?.id;
    if (!userId) throw new UnauthorizedException('Authentication required');
    if (!platformAdminIds().has(Number(userId))) {
      throw new ForbiddenException('Platform admin access required');
    }
    return true;
  }
}

export function platformAdminIds(): Set<number> {
  return new Set(
    (process.env.PLATFORM_ADMIN_USER_IDS ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0),
  );
}

export function isPlatformAdmin(userId: number | undefined): boolean {
  return !!userId && platformAdminIds().has(Number(userId));
}
