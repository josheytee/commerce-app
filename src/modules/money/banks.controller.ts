import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PayoutAccountService } from './payout-account.service';

@ApiTags('Vendor - Earnings and payouts')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller('payout-banks')
export class BanksController {
  constructor(private readonly accounts: PayoutAccountService) {}

  @Get()
  @ApiOperation({ summary: 'Nigerian banks payouts can go to' })
  list() {
    return this.accounts.banks();
  }
}
