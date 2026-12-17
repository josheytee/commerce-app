import { NoRateLimit, SensitiveRateLimit } from 'src/shared/rate-limit/rate-limit';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { FlutterwavePaymentProvider } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { CheckoutPaymentService, CheckoutPaymentStatus } from './checkout-payment.service';
import { PayoutService } from 'src/modules/money/payout.service';

export class VerifyPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  tx_ref: string;

  @IsOptional()
  @Matches(/^\d{1,20}$/)
  transaction_id?: string;
}

@ApiTags('Payments')
@Controller('payments/flutterwave')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private readonly checkoutPayments: CheckoutPaymentService,
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly payouts: PayoutService,
  ) { }

  /**
   * Flutterwave webhook. Authenticated by the `verif-hash` header
   * (FLUTTERWAVE_SECRET_HASH). The body is only used to learn the
   * transaction (or transfer) id; its state is fetched from Flutterwave.
   * Returns 200 once handled (so Flutterwave stops retrying) and 5xx when
   * processing failed (so it retries).
   */
  @NoRateLimit()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async webhook(
    @Headers('verif-hash') signature: string | undefined,
    @Body() body: any,
  ): Promise<{ received: true }> {
    if (!this.flutterwave.isValidWebhookSignature(signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const transactionId = body?.data?.id;
    if (body?.event === 'transfer.completed' && transactionId !== undefined) {
      // A vendor payout settled. The outcome is fetched from Flutterwave.
      await this.payouts.handleTransferWebhook(transactionId);
      return { received: true };
    }
    if (body?.event !== 'charge.completed' || transactionId === undefined) {
      this.logger.log(`Ignoring Flutterwave webhook event ${body?.event ?? 'unknown'}`);
      return { received: true };
    }
    await this.checkoutPayments.handleWebhook(transactionId);
    return { received: true };
  }

  /**
   * Called by the storefront's return page with the query parameters
   * Flutterwave redirected to (tx_ref, transaction_id). Public: the result
   * comes from Flutterwave, not from the caller.
   */
  @SensitiveRateLimit()
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a payment after returning from Flutterwave' })
  verify(@Body() dto: VerifyPaymentDto): Promise<CheckoutPaymentStatus> {
    return this.checkoutPayments.handleRedirect(dto);
  }

  /** Re-check one transaction with Flutterwave and apply it. */
  @Post('reconcile/:transactionId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  @ApiOperation({ summary: 'Admin: re-verify and apply a Flutterwave transaction' })
  reconcile(@Param('transactionId') transactionId: string): Promise<CheckoutPaymentStatus> {
    return this.checkoutPayments.reconcile(transactionId);
  }
}
