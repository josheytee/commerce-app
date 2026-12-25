import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { actorOf } from 'src/modules/admin/audit';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { SetInstantPayoutsDto, UpdateSettlementSettingsDto } from './money.dto';
import { PayoutService } from './payout.service';
import { SettlementService } from './settlement.service';

@ApiTags('Admin - Platform settings')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin')
export class AdminSettlementController {
  constructor(
    private readonly settlement: SettlementService,
    private readonly payouts: PayoutService,
  ) {}

  @Get('settings/settlement')
  @ApiOperation({
    summary: 'Settlement settings: hold, holidays, scheduled payouts, account hold, minimum',
    description:
      'The settings in force and the defaults, when something delivered now would become payable, the next business ' +
      'day, and the last scheduled run.',
  })
  get() {
    return this.settlement.get();
  }

  @Patch('settings/settlement')
  @ApiOperation({
    summary: 'Change settlement settings (audited)',
    description:
      'Send any part; the rest is kept. holidays replaces the whole list. Applies to earnings credited from now on: ' +
      'entries already in the ledger keep their dates.',
  })
  update(@Body() dto: UpdateSettlementSettingsDto, @Req() req: any) {
    return this.settlement.update(dto as Record<string, unknown>, actorOf(req));
  }

  @Post('settlement/run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run the scheduled payout run now (audited)',
    description:
      "Requests a payout of each active vendor's available balance (at least the minimum). Staff approve each one " +
      'as usual. Vendors with a payout open, refunds in flight, no account or a recently changed one are skipped, with ' +
      'the reason. Works even while scheduled payouts are off.',
  })
  run(@Req() req: any) {
    return this.settlement.runDaily({ actor: actorOf(req) });
  }

  @Patch('vendors/:vendorId/instant-payouts')
  @ApiOperation({
    summary: 'Let a business ask for instant payouts, or stop it (audited)',
    description: 'Off for every business by default. Instant payouts must also be on in the settlement settings.',
  })
  setInstant(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: SetInstantPayoutsDto, @Req() req: any) {
    return this.payouts.setInstantEnabled(vendorId, dto.enabled, req.user.id, dto.reason);
  }

  @Get('settlement/reconciliation')
  @ApiOperation({
    summary: 'Payouts whose ledger entries or provider report do not add up',
    description:
      'Read only. Checks each payout has one debit equal to its amount, one reversal if it was cancelled, rejected or ' +
      'failed (none otherwise), that a paid payout matches what the provider sent and still reports success, and ' +
      'that nothing has been processing for over a day.',
  })
  reconciliation() {
    return this.settlement.reconciliation();
  }
}
