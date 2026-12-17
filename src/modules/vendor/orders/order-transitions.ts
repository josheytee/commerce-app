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

/** Statuses in which the order has been paid and not yet shipped. */
export const PAID_CANCELLABLE: readonly OrderStatusEnum[] = [
  S.CONFIRMED,
  S.PROCESSING,
  S.READY_FOR_PICKUP,
];

export function canTransition(from: OrderStatusEnum, to: OrderStatusEnum): boolean {
  return (ORDER_TRANSITIONS[from] ?? []).includes(to);
}

export function assertTransition(from: OrderStatusEnum, to: OrderStatusEnum): void {
  if (!canTransition(from, to)) {
    const allowed = ORDER_TRANSITIONS[from] ?? [];
    throw new BadRequestException(
      `Order cannot go from ${from} to ${to}. Allowed: ${allowed.join(', ') || 'none'}.`,
    );
  }
}
