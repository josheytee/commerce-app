import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PayoutStatus } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { AdminPayoutQueryDto, RejectPayoutDto } from './money.dto';
import { PayoutService } from './payout.service';

@ApiTags('Admin - Money')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/payouts')
export class AdminPayoutsController {
  constructor(private readonly payouts: PayoutService) {}

  @Get()
  @ApiOperation({ summary: 'Payouts by status (default: waiting for approval), with approval_blockers' })
  list(@Query() q: AdminPayoutQueryDto) {
    const where: Record<string, unknown> = { status: q.status ?? PayoutStatus.REQUESTED };
    if (q.vendor_id) where.vendor_id = q.vendor_id;
    return this.payouts.listForAdmin(where, q.page ?? 1, q.limit ?? 50);
  }

  @Get(':id')
  @ApiOperation({ summary: "A payout with the vendor's balance and full account number" })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.payouts.getForAdmin(id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve and send via Flutterwave (audited); 409 with the approval_blockers text if any' })
  approve(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.payouts.approve(id, req.user.id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Reject; the amount returns to the vendor's balance (audited)" })
  reject(@Param('id', ParseIntPipe) id: number, @Body() dto: RejectPayoutDto, @Req() req: any) {
    return this.payouts.reject(id, req.user.id, dto.reason);
  }

  @Post(':id/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-check a processing payout with Flutterwave' })
  refresh(@Param('id', ParseIntPipe) id: number) {
    return this.payouts.refresh(id);
  }
}
