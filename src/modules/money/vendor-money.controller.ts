import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { LedgerService } from './ledger.service';
import { EarningsSummaryQueryDto, InstantQuoteQueryDto, LedgerQueryDto, RequestPayoutDto, SetFeeBearerDto, SetPayoutAccountDto, VendorPayoutQueryDto } from './money.dto';
import { FeeSettingsService } from './fee-settings.service';
import { SettlementService } from './settlement.service';
import { PayoutService } from './payout.service';
import { PayoutAccountService } from './payout-account.service';

/** A vendor's earnings. Owners, or members with finance:view. */
@ApiTags('Vendor - Earnings and payouts')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId')
export class VendorMoneyController {
  constructor(
    private readonly ledger: LedgerService,
    private readonly accounts: PayoutAccountService,
    private readonly payouts: PayoutService,
    private readonly fees: FeeSettingsService,
    private readonly settlement: SettlementService,
  ) {}

  private async paymentSettingsOf(vendorId: number) {
    return { ...(await this.fees.forVendor(vendorId)), settlement: await this.settlement.forVendor() };
  }

  @Get('payment-settings')
  @Permissions('finance:view')
  @ApiOperation({
    summary: 'Platform fee, VAT and service charge as they apply to this vendor',
    description:
      "The commission rate, who pays it (and whether the vendor may choose), the VAT rate and exemptions, the service " +
      'charge, what a ₦10,000 order looks like under each choice, and settlement: when earnings become payable, ' +
      'whether payouts are requested automatically, the account-change hold and the minimum payout.',
  })
  paymentSettings(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.paymentSettingsOf(vendorId);
  }

  /** Owner only: no @Permissions on a write means owners alone pass. */
  @Put('payment-settings')
  @ApiOperation({
    summary: 'Choose who pays the platform fee (owner only)',
    description:
      'vendor: taken out of your earnings. customer: added to the checkout total. null: the platform default. ' +
      '403 while the platform does not let vendors choose. Applies to orders placed from now on.',
  })
  async setPaymentSettings(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: SetFeeBearerDto, @Req() req: any) {
    await this.fees.setVendorBearer(vendorId, dto.platform_fee_bearer ?? null, req.user.id);
    return this.paymentSettingsOf(vendorId);
  }

  @Get('balance')
  @Permissions('finance:view')
  @ApiOperation({ summary: 'Available (payable now) and pending (in hold) earnings' })
  balance(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.ledger.balance(vendorId);
  }

  @Get('ledger')
  @Permissions('finance:view')
  @ApiOperation({
    summary: 'Earnings history: sales, refunds, payouts, adjustments',
    description: 'Newest first; filter by entry type, available (payable now) or pending (on hold), and the Lagos day it was recorded.',
  })
  ledgerEntries(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: LedgerQueryDto) {
    return this.ledger.entries(vendorId, q.page ?? 1, q.limit ?? 50, q);
  }

  @Get('earnings/summary')
  @Permissions('finance:view')
  @ApiOperation({
    summary: 'Earnings for a period, from the ledger',
    description:
      'Ledger entries recorded in the period, by currency: sales (the vendor share after commission), refunds, adjustments, ' +
      'payouts (reserved less returned) and net. Plus payouts requested in the period by status. With store_id only that ' +
      "store's sales and refunds count, and payouts are left out (they are vendor-wide). Balances stay on GET balance.",
  })
  earningsSummary(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: EarningsSummaryQueryDto) {
    return this.ledger.earningsSummary(vendorId, q);
  }

  @Get('payout-account')
  @Permissions('finance:view')
  @ApiOperation({ summary: 'Where payouts go (account number masked)' })
  async payoutAccount(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return { account: await this.accounts.get(vendorId) };
  }

  /** Owner only: no @Permissions on a write means owners alone pass. */
  @Put('payout-account')
  @ApiOperation({
    summary: 'Set where payouts go (owner only)',
    description: 'The bank must recognise the account; the holder name comes from the bank. Payouts to a new account wait the settlement setting payout_account_hold_hours (default 24).',
  })
  setPayoutAccount(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() dto: SetPayoutAccountDto,
    @Req() req: any,
  ) {
    return this.accounts.set(vendorId, req.user.id, dto.bank_code, dto.account_number);
  }

  @Get('payouts')
  @Permissions('finance:view')
  @ApiOperation({ summary: 'Payout history', description: 'Newest first; filter by status and the Lagos day it was requested.' })
  listPayouts(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: VendorPayoutQueryDto) {
    return this.payouts.listForVendor(vendorId, q.page ?? 1, q.limit ?? 50, q);
  }

  @Post('payouts')
  @ApiOperation({
    summary: 'Ask to be paid (owner only)',
    description: 'Reserves the amount from the available balance until a platform admin approves or rejects it. One payout at a time.',
  })
  requestPayout(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: RequestPayoutDto, @Req() req: any) {
    return this.payouts.request(vendorId, req.user.id, dto.amount);
  }

  @Get('payouts/instant')
  @Permissions('finance:view')
  @ApiOperation({
    summary: 'Can this business be paid instantly now, and what would it cost?',
    description:
      'eligible, the reasons if not (instant payouts off, not enabled for the business, account changed recently, a ' +
      'payout or refund in progress, too little available), the fee and what reaches the bank, and next_release: when ' +
      'more earnings become available. amount defaults to the whole available balance.',
  })
  instantQuote(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: InstantQuoteQueryDto) {
    return this.payouts.instantQuote(vendorId, q.amount);
  }

  @Post('payouts/instant')
  @ApiOperation({
    summary: 'Ask for an instant payout of available money (owner only)',
    description:
      'Only money already available, for the instant fee (the transfer sends amount - fee). A platform admin still ' +
      'approves it; it is listed first. 409 with the reasons when not eligible.',
  })
  requestInstant(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: RequestPayoutDto, @Req() req: any) {
    return this.payouts.requestInstant(vendorId, req.user.id, dto.amount);
  }

  @Post('payouts/:payoutId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw a payout request not yet approved (owner only)' })
  cancelPayout(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('payoutId', ParseIntPipe) payoutId: number,
    @Req() req: any,
  ) {
    return this.payouts.cancel(vendorId, payoutId, req.user.id);
  }
}
