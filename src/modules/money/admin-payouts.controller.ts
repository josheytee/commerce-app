import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PayoutStatus } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { AdminPayoutFilterDto, AdminPayoutQueryDto, RejectPayoutDto } from './money.dto';
import { Op } from 'sequelize';
import { assertRange, lagosDayEndDate, lagosDayStartDate } from 'src/shared/listing/listing-query';
import { PayoutService } from './payout.service';

@ApiTags('Admin - Money')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/payouts')
export class AdminPayoutsController {
  constructor(private readonly payouts: PayoutService) {}

  @Get()
  @ApiOperation({
    summary: 'Payouts by status (default: waiting for approval), with approval_blockers',
    description: 'Filter by status (comma list), business and the Lagos day requested.',
  })
  list(@Query() q: AdminPayoutQueryDto) {
    assertRange(q);
    const where: Record<string | symbol, unknown> = { status: q.status?.length ? q.status : PayoutStatus.REQUESTED };
    if (q.vendor_id) where.vendor_id = q.vendor_id;
    if (q.from || q.to) {
      where.created_at = {
        ...(q.from ? { [Op.gte]: lagosDayStartDate(q.from) } : {}),
        ...(q.to ? { [Op.lt]: lagosDayEndDate(q.to) } : {}),
      };
    }
    return this.payouts.listForAdmin(where, q.page ?? 1, q.limit ?? 50);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Payout counts and amounts by status, and what vendors are owed',
    description:
      'by_status: payouts requested in the period, by status and currency. owed: the sum of vendor ledger balances ' +
      '(available now and on hold), for one business or all; not affected by the dates.',
  })
  summary(@Query() q: AdminPayoutFilterDto) {
    return this.payouts.summaryForAdmin(q);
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

  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Retry a failed payout (audited)',
    description:
      "Creates a new payout request for the same amount (its money went back to the vendor's balance when it failed), " +
      'with a new reference, to the vendor\'s current account. It still needs approval. Once per failed payout.',
  })
  retry(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.payouts.retry(id, req.user.id);
  }

  @Post(':id/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-check a processing payout with Flutterwave' })
  refresh(@Param('id', ParseIntPipe) id: number) {
    return this.payouts.refresh(id);
  }
}
