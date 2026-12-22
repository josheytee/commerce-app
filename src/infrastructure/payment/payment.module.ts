// src/infrastructure/payment/payment.module.ts
import { Module } from '@nestjs/common';
import { FlutterwavePaymentProvider } from './providers/flutterwave.provider';

/**
 * Payment provider clients only. Deciding what a payment means for an order
 * (verification, confirmation, failure) lives in the orders module
 * (CheckoutPaymentService), so this module depends on nothing else.
 */
@Module({
  providers: [FlutterwavePaymentProvider],
  exports: [FlutterwavePaymentProvider],
})
export class PaymentModule { }
