import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { VendorMoneyController } from './vendor-money.controller';
import { AdminMoneyController } from './admin-money.controller';
import { BanksController } from './banks.controller';
import { PayoutAccountService } from './payout-account.service';
import { PayoutService } from './payout.service';
import { AdminPayoutsController } from './admin-payouts.controller';
import { PaymentModule } from 'src/infrastructure/payment/payment.module';
import { AdminFeeSettingsController } from './admin-fee-settings.controller';
import { FeeSettingsService } from './fee-settings.service';

/** Vendor earnings: ledger, balances, payouts. */
@Global()
@Module({
  imports: [PaymentModule],
  controllers: [VendorMoneyController, AdminMoneyController, AdminPayoutsController, AdminFeeSettingsController, BanksController],
  providers: [LedgerService, PayoutAccountService, PayoutService, FeeSettingsService],
  exports: [LedgerService, PayoutAccountService, PayoutService, FeeSettingsService],
})
export class MoneyModule {}
