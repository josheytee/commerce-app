// src/payment/payment.controller.ts
import {
  Controller,
  Post,
  Body,
  Param,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { PaymentService } from './payment.service';

@Controller('payment')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) { }

  // Ad-hoc payment links for any amount: platform admins only. Customer
  // checkout initializes payments through the order service instead.
  @Post()
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  async initializePayment(@Body() paymentDto: any) {
    const { amount, currency, ...customerDetails } = paymentDto;
    return this.paymentService.initializePayment(
      amount,
      currency,
      customerDetails,
    );
  }
  @Get('/{id}/status')
  async handleFlutterwaveCallback(@Query() queryParams: any): Promise<void> {
    await this.paymentService.handlePaymentCallback('order', queryParams);
  }

  @Post('verify/:transactionId')
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  async verifyPayment(@Param('transactionId') transactionId: string) {
    return this.paymentService.verifyPayment(transactionId);
  }
}
