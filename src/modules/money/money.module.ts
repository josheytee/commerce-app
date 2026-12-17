import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { VendorMoneyController } from './vendor-money.controller';
import { AdminMoneyController } from './admin-money.controller';
import { BanksController } from './banks.controller';
import { PayoutAccountService } from './payout-account.service';
import { PayoutService } from './payout.service';
import { AdminPayoutsController } from './admin-payouts.controller';
import { PaymentModule } from 'src/infrastructure/payment/payment.module';

/** Vendor earnings: ledger, balances, payouts. */
@Global()
@Module({
  imports: [PaymentModule],
  controllers: [VendorMoneyController, AdminMoneyController, AdminPayoutsController, BanksController],
  providers: [LedgerService, PayoutAccountService, PayoutService],
  exports: [LedgerService, PayoutAccountService, PayoutService],
})
export class MoneyModule {}
