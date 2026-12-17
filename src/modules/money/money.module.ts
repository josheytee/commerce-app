import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { VendorMoneyController } from './vendor-money.controller';
import { AdminMoneyController } from './admin-money.controller';
import { BanksController } from './banks.controller';
import { PayoutAccountService } from './payout-account.service';
import { PaymentModule } from 'src/infrastructure/payment/payment.module';

/** Vendor earnings: ledger, balances, payouts. */
@Global()
@Module({
  imports: [PaymentModule],
  controllers: [VendorMoneyController, AdminMoneyController, BanksController],
  providers: [LedgerService, PayoutAccountService],
  exports: [LedgerService, PayoutAccountService],
})
export class MoneyModule {}
