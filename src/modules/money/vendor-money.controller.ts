import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { LedgerService } from './ledger.service';
import { PageQueryDto } from './money.dto';

/** A vendor's earnings. Owners, or members with finance:view. */
@ApiTags('Vendor - Earnings and payouts')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId')
export class VendorMoneyController {
  constructor(private readonly ledger: LedgerService) {}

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
}
