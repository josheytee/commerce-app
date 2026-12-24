import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { actorOf } from 'src/modules/admin/audit';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { FeeSettingsService } from './fee-settings.service';
import { UpdateFeeSettingsDto } from './money.dto';

@ApiTags('Admin - Platform settings')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/settings/fees')
export class AdminFeeSettingsController {
  constructor(private readonly fees: FeeSettingsService) {}

  @Get()
  @ApiOperation({
    summary: 'Platform fee, VAT and service charge settings',
    description: 'The settings in force, the defaults, and whether staff have changed them yet.',
  })
  get() {
    return this.fees.get();
  }

  @Patch()
  @ApiOperation({
    summary: 'Change platform fee, VAT and service charge settings (audited)',
    description:
      'Send any part; the rest is kept. Applies to orders placed from now on; orders already placed keep what they ' +
      'recorded. Vendors whose own commission is outside a new range are listed in vendors_outside_range (not changed).',
  })
  update(@Body() dto: UpdateFeeSettingsDto, @Req() req: any) {
    return this.fees.update(dto, actorOf(req));
  }
}
