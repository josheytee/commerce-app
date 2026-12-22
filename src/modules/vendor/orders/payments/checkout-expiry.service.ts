import { scheduleJob } from 'src/shared/background-jobs';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { FlutterwavePaymentProvider } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { InventoryReservationService } from 'src/modules/vendor/inventory/inventory-reservation.service';
import { OrderService } from '../order.service';
import { CheckoutPaymentService, PAID_OUTCOMES } from './checkout-payment.service';
import { toTxRef } from './tx-ref';

const DEFAULT_INTERVAL_MS = 60_000;

/**
 * Releases stock that unpaid checkouts and abandoned carts are holding.
 *
 * Every CHECKOUT_SWEEP_INTERVAL_MS (default 60 s; 0 turns it off):
 * 1. For each open checkout past its payment window and grace, ask
 *    Flutterwave about every payment attempt. A successful one is applied
 *    (a missed webhook); otherwise the checkout expires and its stock is
 *    released. If Flutterwave cannot be reached the checkout is left for
 *    the next run.
 * 2. Release expired cart reservations that no order owns.
 *
 * Before both, successful payments that failed to apply are tried again
 * (CheckoutPaymentService.retryFailed), without waiting for expiry.
 *
 * Safe to run on several instances: each checkout is closed under a row
 * lock, and payments are applied once (payment_events).
 */
@Injectable()
export class CheckoutExpiryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CheckoutExpiryService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly orders: OrderService,
    private readonly payments: CheckoutPaymentService,
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly reservations: InventoryReservationService,
  ) {}

  onApplicationBootstrap(): void {
    const raw = process.env.CHECKOUT_SWEEP_INTERVAL_MS;
    const interval = raw === undefined || raw === '' ? DEFAULT_INTERVAL_MS : Number(raw);
    if (process.env.NODE_ENV === 'test' || !Number.isFinite(interval) || interval <= 0) {
      return;
    }
    this.timer = scheduleJob('checkout-expiry', interval, () => this.sweep());
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One pass. Overlapping runs on the same instance are skipped. Rejects if
   * the pass fails as a whole (a checkout that can't be checked is only
   * logged and left for the next run).
   */
  async sweep(): Promise<{ expired: number; recovered: number; reservations: number }> {
    const result = { expired: 0, recovered: 0, reservations: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      // Payments that came through but failed to apply: don't wait for expiry
      result.recovered += await this.payments.retryFailed();
      for (const session of await this.orders.findExpiredOpenCheckouts()) {
        try {
          if (await this.recoverPayment(session.checkout_reference, session.metadata?.payment_attempts ?? 0)) {
            result.recovered++;
          } else if (await this.orders.expireCheckout(session.id)) {
            result.expired++;
          }
        } catch (error) {
          this.logger.warn(
            `Checkout ${session.id} left open: ${(error as Error).message}`,
          );
        }
      }
      result.reservations = await this.reservations.expireStaleReservations();
      if (result.expired || result.recovered) {
        this.logger.log(
          `Checkout sweep: ${result.expired} expired, ${result.recovered} paid (missed webhook or retried)`,
        );
      }
    } catch (error) {
      // Rethrown so the job heartbeat records the failure (GET /health goes
      // "degraded" when it keeps failing); runJob logs it and never lets it
      // crash the process.
      this.logger.error(`Checkout sweep failed: ${(error as Error).message}`);
      throw error;
    } finally {
      this.running = false;
    }
    return result;
  }

  /**
   * True if a payment attempt succeeded at Flutterwave and paid for the
   * checkout. A successful payment that can't (e.g. underpaid) is recorded
   * for review by apply(), and the checkout then expires as usual.
   * Throws if Flutterwave can't be reached.
   */
  private async recoverPayment(reference: string, attempts: number): Promise<boolean> {
    // Older checkouts have no attempt count but may have paid under the plain reference.
    for (let attempt = Math.max(attempts, 1); attempt >= 1; attempt--) {
      const tx = await this.flutterwave.findTransactionByReference(toTxRef(reference, attempt));
      if (tx?.status === 'successful') {
        const { outcome } = await this.payments.apply(tx, 'sweep');
        if (PAID_OUTCOMES.has(outcome)) {
          return true;
        }
      }
    }
    return false;
  }
}
