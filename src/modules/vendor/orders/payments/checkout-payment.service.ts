import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Op, UniqueConstraintError } from 'sequelize';
import {
  FlutterwavePaymentProvider,
  FlutterwaveTransaction,
} from 'src/infrastructure/payment/providers/flutterwave.provider';
import { PaymentEventModel } from 'src/infrastructure/database/models/payment-event.model';
import { CheckoutSessionModel } from 'src/infrastructure/database/models/checkout-session.model';
import { OrderModel } from 'src/infrastructure/database/models/order.model';
import { PaymentProviderEnum, PaymentStatusEnum } from 'src/shared';
import { OrderService } from '../order.service';
import { checkoutReferenceFromTxRef, toTxRef } from './tx-ref';

export type PaymentSource = 'webhook' | 'redirect' | 'admin' | 'sweep' | 'check';

/** What happened to a provider transaction. Stored on payment_events.outcome. */
export enum PaymentOutcome {
  CONFIRMED = 'confirmed',
  ALREADY_PAID = 'already_paid',
  FAILED = 'failed',
  PENDING = 'pending',
  /** Paid, but the amount/currency does not match the checkout. Needs review. */
  AMOUNT_MISMATCH = 'amount_mismatch',
  /** Paid after the checkout had failed/expired/cancelled. Needs refund or review. */
  PAID_AFTER_CLOSE = 'paid_after_close',
  UNKNOWN_REFERENCE = 'unknown_reference',
  /**
   * A second successful transaction for a checkout another transaction
   * already paid. Not applied (no order or ledger change); needs a refund
   * or review.
   */
  DUPLICATE_PAYMENT = 'duplicate_payment',
  /** Paid more than the checkout total: the checkout is confirmed, the excess needs review. */
  OVERPAID = 'overpaid',
}

/** Outcomes that need a person to look at them. */
export const NEEDS_REVIEW = new Set<string>([
  PaymentOutcome.AMOUNT_MISMATCH,
  PaymentOutcome.PAID_AFTER_CLOSE,
  PaymentOutcome.UNKNOWN_REFERENCE,
  PaymentOutcome.DUPLICATE_PAYMENT,
  PaymentOutcome.OVERPAID,
]);

/** Outcomes after which the checkout is paid by this transaction (or already was). */
export const PAID_OUTCOMES = new Set<string>([
  PaymentOutcome.CONFIRMED,
  PaymentOutcome.ALREADY_PAID,
  PaymentOutcome.OVERPAID,
]);

export interface CheckoutPaymentStatus {
  checkout_reference: string | null;
  payment_status: PaymentStatusEnum | null;
  outcome: PaymentOutcome;
  orders: Array<{ id: number; order_reference: string; status: string }>;
}

const PROVIDER = PaymentProviderEnum.FLUTTERWAVE;

/**
 * Applies Flutterwave transactions to checkouts.
 *
 * Never trusts what the client or the webhook body says about a payment:
 * the transaction is always fetched from Flutterwave, and it only confirms a
 * checkout when Flutterwave says "successful", the tx_ref matches the
 * checkout, and the amount and currency cover the checkout total.
 */
@Injectable()
export class CheckoutPaymentService {
  private readonly logger = new Logger(CheckoutPaymentService.name);

  constructor(
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly orderService: OrderService,
  ) { }

  /** Webhook: Flutterwave tells us a transaction id; we look it up ourselves. */
  async handleWebhook(transactionId: string | number): Promise<CheckoutPaymentStatus> {
    const tx = await this.flutterwave.getTransaction(transactionId);
    return this.apply(tx, 'webhook');
  }

  /**
   * Customer returned from the payment page. With a transaction id, verify
   * it and apply it. Without one (customer cancelled), just report status:
   * a client-side "cancelled" never fails a checkout.
   */
  async handleRedirect(input: {
    tx_ref: string;
    transaction_id?: string;
  }): Promise<CheckoutPaymentStatus> {
    if (!input.transaction_id) {
      return this.currentStatus(input.tx_ref, PaymentOutcome.PENDING);
    }
    const tx = await this.flutterwave.getTransaction(input.transaction_id);
    if (tx.tx_ref !== input.tx_ref) {
      throw new BadRequestException('Transaction does not match this checkout');
    }
    return this.apply(tx, 'redirect');
  }

  /**
   * The buyer asks whether their payment went through: look up each payment
   * attempt at Flutterwave and apply a successful one now, instead of
   * waiting for the webhook or the sweep. If applying fails, the error is
   * kept on the payment event (the sweep retries it, staff see it) and the
   * buyer sees the checkout still pending.
   */
  async checkNow(checkoutSessionId: number): Promise<CheckoutPaymentStatus> {
    const session = await CheckoutSessionModel.findByPk(checkoutSessionId);
    if (!session) throw new NotFoundException('Checkout not found');
    let outcome = PaymentOutcome.PENDING;
    if (isOpen(session.payment_status)) {
      const attempts = Math.max(Number(session.metadata?.payment_attempts ?? 0), 1);
      for (let attempt = attempts; attempt >= 1; attempt--) {
        const tx = await this.flutterwave.findTransactionByReference(
          toTxRef(session.checkout_reference, attempt),
        );
        if (tx?.status !== 'successful') continue;
        try {
          outcome = (await this.apply(tx, 'check')).outcome;
        } catch (err) {
          this.logger.error(
            `Checkout ${session.id}: payment ${tx.id} found but not applied: ${(err as Error).message}`,
          );
        }
        break;
      }
    }
    return this.currentStatus(session.checkout_reference, outcome);
  }

  /**
   * Successful payments that failed to apply (an error, e.g. a bug or the
   * database being unavailable) are tried again, from the newest event, for
   * up to three days or until staff close them. Returns how many now paid
   * their checkout. Used by the checkout sweep every minute.
   */
  async retryFailed(limit = 20): Promise<number> {
    const events = await PaymentEventModel.findAll({
      where: {
        provider: PROVIDER,
        status: 'successful',
        processed_at: null,
        resolved_at: null,
        error: { [Op.ne]: null },
        transaction_id: { [Op.ne]: null },
        created_at: { [Op.gt]: new Date(Date.now() - 3 * 24 * 3600_000) },
      },
      order: [['created_at', 'DESC']],
      limit,
    });
    let paid = 0;
    for (const event of events) {
      try {
        const tx = await this.flutterwave.getTransaction(event.transaction_id!);
        const { outcome } = await this.apply(tx, event.source as PaymentSource);
        if (PAID_OUTCOMES.has(outcome)) paid++;
      } catch (err) {
        this.logger.warn(`Payment event ${event.id} still not applied: ${(err as Error).message}`);
      }
    }
    return paid;
  }

  /** Admin reconciliation of a single transaction. */
  async reconcile(transactionId: string): Promise<CheckoutPaymentStatus> {
    const tx = await this.flutterwave.getTransaction(transactionId);
    return this.apply(tx, 'admin');
  }

  async apply(tx: FlutterwaveTransaction, source: PaymentSource): Promise<CheckoutPaymentStatus> {
    const event = await this.claimEvent(tx, source);
    if (event.processed_at) {
      // Same transaction + status already handled: report, do nothing.
      return this.currentStatus(tx.tx_ref, event.outcome as PaymentOutcome);
    }

    try {
      const { outcome, sessionId } = await this.decideRetryingConflicts(tx);
      await event.update({
        outcome,
        checkout_session_id: sessionId,
        processed_at: new Date(),
        error: null,
      });
      if (NEEDS_REVIEW.has(outcome)) {
        this.logger.error(
          `Payment needs review: ${outcome} (flutterwave tx ${tx.id}, tx_ref ${tx.tx_ref}, ${tx.amount} ${tx.currency})`,
        );
      }
      return this.currentStatus(tx.tx_ref, outcome);
    } catch (err) {
      // Leave processed_at empty so the provider's retry processes it again.
      await event.update({ error: (err as Error).message }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Two payments for one checkout at the same moment: the one that loses the
   * checkout's row lock gets a serialization failure (repeatable read).
   * Decide again, once: it then sees the checkout paid by the other.
   */
  private async decideRetryingConflicts(tx: FlutterwaveTransaction) {
    try {
      return await this.decide(tx);
    } catch (err) {
      if ((err as any)?.parent?.code !== '40001' && (err as any)?.original?.code !== '40001') throw err;
      return this.decide(tx);
    }
  }

  private async decide(
    tx: FlutterwaveTransaction,
  ): Promise<{ outcome: PaymentOutcome; sessionId: number | null }> {
    const session = await CheckoutSessionModel.findOne({
      where: { checkout_reference: checkoutReferenceFromTxRef(tx.tx_ref) },
    });
    if (!session) return { outcome: PaymentOutcome.UNKNOWN_REFERENCE, sessionId: null };

    if (tx.status === 'successful') {
      const txId = String(tx.id);
      // The transaction that paid this checkout, seen again: nothing to do,
      // even if the checkout has since been (partly) refunded.
      if (session.payment_reference && session.payment_reference === txId) {
        return { outcome: PaymentOutcome.ALREADY_PAID, sessionId: session.id };
      }
      // Another transaction already paid it: this is a second charge.
      if (session.payment_status === PaymentStatusEnum.PAID) {
        return { outcome: PaymentOutcome.DUPLICATE_PAYMENT, sessionId: session.id };
      }
      if (!coversCheckout(tx, session)) {
        return { outcome: PaymentOutcome.AMOUNT_MISMATCH, sessionId: session.id };
      }
      if (!isOpen(session.payment_status)) {
        return { outcome: PaymentOutcome.PAID_AFTER_CLOSE, sessionId: session.id };
      }
      const result = await this.orderService.confirmCheckoutPayment(
        session.id,
        txId,
        PROVIDER,
        summarize(tx),
      );
      if (!result.confirmed) {
        // Lost a race with another payment for the same checkout.
        return {
          outcome: result.payment_reference === txId ? PaymentOutcome.ALREADY_PAID : PaymentOutcome.DUPLICATE_PAYMENT,
          sessionId: session.id,
        };
      }
      return {
        outcome: overpays(tx, session) ? PaymentOutcome.OVERPAID : PaymentOutcome.CONFIRMED,
        sessionId: session.id,
      };
    }

    if (tx.status === 'failed') {
      if (isOpen(session.payment_status)) {
        await this.orderService.handlePaymentFailure(
          session.id,
          'Payment failed at Flutterwave',
          'provider_failed',
        );
      }
      return { outcome: PaymentOutcome.FAILED, sessionId: session.id };
    }

    return { outcome: PaymentOutcome.PENDING, sessionId: session.id };
  }

  /**
   * Record the event, or find the existing record of it. The unique
   * (provider, provider_event_id) key means concurrent deliveries of the same
   * event resolve to one row.
   */
  private async claimEvent(
    tx: FlutterwaveTransaction,
    source: PaymentSource,
  ): Promise<PaymentEventModel> {
    const provider_event_id = `${tx.id}:${tx.status}`;
    try {
      return await PaymentEventModel.create({
        provider: PROVIDER,
        source,
        provider_event_id,
        tx_ref: tx.tx_ref,
        transaction_id: String(tx.id),
        status: tx.status,
        amount: String(tx.amount),
        currency: tx.currency,
        payload: summarize(tx),
      } as any);
    } catch (err) {
      if (!(err instanceof UniqueConstraintError)) throw err;
      const existing = await PaymentEventModel.findOne({
        where: { provider: PROVIDER, provider_event_id },
      });
      if (!existing) throw err;
      return existing;
    }
  }

  private async currentStatus(
    txRef: string,
    outcome: PaymentOutcome,
  ): Promise<CheckoutPaymentStatus> {
    const session = await CheckoutSessionModel.findOne({
      where: { checkout_reference: checkoutReferenceFromTxRef(txRef) },
      include: [{ model: OrderModel, as: 'orders', attributes: ['id', 'order_reference', 'status'] }],
    });
    return {
      checkout_reference: session?.checkout_reference ?? null,
      payment_status: (session?.payment_status as PaymentStatusEnum) ?? null,
      outcome,
      orders: (session?.orders ?? []).map((o) => ({
        id: o.id,
        order_reference: o.order_reference,
        status: o.status,
      })),
    };
  }
}

const OPEN_STATUSES = new Set<string>([PaymentStatusEnum.PENDING, PaymentStatusEnum.PROCESSING]);

function isOpen(status: string): boolean {
  return OPEN_STATUSES.has(status);
}

/** Paid in the checkout's currency, and at least the checkout total. */
export function coversCheckout(
  tx: Pick<FlutterwaveTransaction, 'amount' | 'currency'>,
  session: Pick<CheckoutSessionModel, 'total_amount' | 'currency'>,
): boolean {
  const due = Math.round(Number(session.total_amount) * 100);
  const paid = Math.round(Number(tx.amount) * 100);
  return (
    Number.isFinite(due) &&
    due > 0 &&
    tx.currency?.toUpperCase() === String(session.currency).toUpperCase() &&
    paid >= due
  );
}

/** Paid more than the checkout total (the excess is kept on the payment event). */
export function overpays(
  tx: Pick<FlutterwaveTransaction, 'amount'>,
  session: Pick<CheckoutSessionModel, 'total_amount'>,
): boolean {
  return Math.round(Number(tx.amount) * 100) > Math.round(Number(session.total_amount) * 100);
}

function summarize(tx: FlutterwaveTransaction): Record<string, unknown> {
  return {
    id: tx.id,
    tx_ref: tx.tx_ref,
    flw_ref: tx.flw_ref,
    status: tx.status,
    amount: tx.amount,
    charged_amount: tx.charged_amount,
    currency: tx.currency,
    payment_type: tx.payment_type,
    created_at: tx.created_at,
  };
}
