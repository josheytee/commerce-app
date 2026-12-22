import { BadRequestException } from '@nestjs/common';
import { OrderStatusEnum } from 'src/shared';

const S = OrderStatusEnum;

/**
 * The order lifecycle. Payment statuses (pending_payment → confirmed /
 * payment_failed) are set only by the payment flow; refunds only by the
 * refund flow. Everything a vendor or customer can do is listed here.
 *
 * Cancelling is only possible before the goods leave the store; after that
 * it is a return, which is not built yet.
 */
export const ORDER_TRANSITIONS: Readonly<Record<string, readonly OrderStatusEnum[]>> = {
  [S.PENDING_PAYMENT]: [S.CONFIRMED, S.PAYMENT_FAILED, S.CANCELLED],
  [S.CONFIRMED]: [S.PROCESSING, S.READY_FOR_PICKUP, S.OUT_FOR_DELIVERY, S.CANCELLED],
  [S.PROCESSING]: [S.READY_FOR_PICKUP, S.OUT_FOR_DELIVERY, S.CANCELLED],
  [S.READY_FOR_PICKUP]: [S.COMPLETED, S.CANCELLED],
  [S.OUT_FOR_DELIVERY]: [S.DELIVERED],
  [S.DELIVERED]: [S.COMPLETED],
  [S.PAYMENT_FAILED]: [],
  [S.COMPLETED]: [],
  [S.CANCELLED]: [],
  [S.REFUNDED]: [],
  [S.PARTIALLY_REFUNDED]: [],
};

/**
 * Appointment (service) orders: confirmed when paid, processing once the
 * customer has checked in with their code, completed when the service is
 * done (or the customer did not turn up). Cancelling stops at check-in.
 */
export const APPOINTMENT_TRANSITIONS: Readonly<Record<string, readonly OrderStatusEnum[]>> = {
  [S.PENDING_PAYMENT]: [S.CONFIRMED, S.PAYMENT_FAILED, S.CANCELLED],
  [S.CONFIRMED]: [S.PROCESSING, S.COMPLETED, S.CANCELLED],
  [S.PROCESSING]: [S.COMPLETED],
};

/** Statuses in which the order has been paid and not yet shipped. */
export const PAID_CANCELLABLE: readonly OrderStatusEnum[] = [
  S.CONFIRMED,
  S.PROCESSING,
  S.READY_FOR_PICKUP,
];

/**
 * Digital orders: nothing is shipped, so a paid one is completed at once
 * (its downloads are on the buyer's order page).
 */
export const DIGITAL_TRANSITIONS: Readonly<Record<string, readonly OrderStatusEnum[]>> = {
  [S.PENDING_PAYMENT]: [S.CONFIRMED, S.PAYMENT_FAILED, S.CANCELLED],
  [S.CONFIRMED]: [S.COMPLETED, S.CANCELLED],
};

const tableFor = (mode?: string | null) =>
  mode === 'appointment'
    ? APPOINTMENT_TRANSITIONS
    : mode === 'digital'
      ? DIGITAL_TRANSITIONS
      : ORDER_TRANSITIONS;

export function canTransition(from: OrderStatusEnum, to: OrderStatusEnum, mode?: string | null): boolean {
  return (tableFor(mode)[from] ?? []).includes(to);
}

export function assertTransition(from: OrderStatusEnum, to: OrderStatusEnum, mode?: string | null): void {
  if (!canTransition(from, to, mode)) {
    const allowed = tableFor(mode)[from] ?? [];
    throw new BadRequestException(
      `Order cannot go from ${from} to ${to}. Allowed: ${allowed.join(', ') || 'none'}.`,
    );
  }
}
