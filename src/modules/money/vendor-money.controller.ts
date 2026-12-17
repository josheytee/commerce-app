import { Body, Controller, Get, Param, ParseIntPipe, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { LedgerService } from './ledger.service';
import { PageQueryDto, SetPayoutAccountDto } from './money.dto';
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
  ) {}

  @Get('balance')
  @Permissions('finance:view')
  @ApiOperation({ summary: 'Available (payable now) and pending (in hold) earnings' })
  balance(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.ledger.balance(vendorId);
  }

  @Get('ledger')
  @Permissions('finance:view')
  @ApiOperation({ summary: 'Earnings history: sales, refunds, payouts, adjustments' })
  ledgerEntries(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: PageQueryDto) {
    return this.ledger.entries(vendorId, q.page ?? 1, q.limit ?? 50);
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
    description: 'The bank must recognise the account; the holder name comes from the bank. Payouts to a new account wait PAYOUT_ACCOUNT_COOLDOWN_HOURS (default 24).',
  })
  setPayoutAccount(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() dto: SetPayoutAccountDto,
    @Req() req: any,
  ) {
    return this.accounts.set(vendorId, req.user.id, dto.bank_code, dto.account_number);
  }
}
