import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';

/** Lets the platform admin app check, after sign-in, that the account is staff. */
@ApiTags('Admin')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/me')
export class AdminMeController {
  @Get()
  @ApiOperation({ summary: 'The signed-in platform admin (403 for everyone else)' })
  me(@Req() req: any) {
    const u = req.user;
    return {
      id: u.id,
      email: u.email,
      name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || u.email,
    };
  }
}
