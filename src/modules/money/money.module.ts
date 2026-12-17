import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { VendorMoneyController } from './vendor-money.controller';
import { AdminMoneyController } from './admin-money.controller';

/** Vendor earnings: ledger, balances, payouts. */
@Global()
@Module({
  controllers: [VendorMoneyController, AdminMoneyController],
  providers: [LedgerService],
  exports: [LedgerService],
})
export class MoneyModule {}
