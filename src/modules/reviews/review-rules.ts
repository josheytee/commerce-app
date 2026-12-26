/**
 * Who may review what. Pure: the facts come from one query over the order
 * item, its order, product and any existing review (ReviewEligibility).
 *
 * An order item can be reviewed by the customer who ordered it when:
 * - the order is delivered or completed (delivery: delivered then
 *   completed; pickup: completed at handover; digital: completed when paid,
 *   with the downloads ready);
 * - the item itself was delivered or completed, and not all of it was
 *   cancelled or refunded;
 * - it is a product, not a service booking (services need their own review
 *   design: appointment orders and service items are never eligible);
 * - the product still exists and has not been taken down by staff;
 * - it has no review yet (one per order item, whatever its status).
 */

export const REVIEWABLE_ORDER_STATUSES = ['delivered', 'completed'] as const;
export const REVIEWABLE_ITEM_STATUSES = ['delivered', 'completed'] as const;

export type ReviewBlock =
  | 'not_delivered'
  | 'cancelled'
  | 'service'
  | 'product_unavailable'
  | 'already_reviewed';

export const REVIEW_BLOCK_MESSAGES: Record<ReviewBlock, string> = {
  not_delivered: 'You can review this item once it has been delivered',
  cancelled: 'This item was cancelled or refunded, so it cannot be reviewed',
  service: 'Bookings are not reviewed here',
  product_unavailable: 'This product is no longer available to review',
  already_reviewed: 'You have already reviewed this item',
};

export interface ReviewItemFacts {
  order_status: string;
  fulfillment_mode: string | null;
  item_status: string;
  fulfillment_type: string | null;
  quantity: number;
  refunded_quantity: number;
  cancelled_quantity: number;
  product_id: number | null;
  product_type: string | null;
  product_deleted: boolean;
  product_removed: boolean;
  has_review: boolean;
}

/** Why this item can't be reviewed now, or null when it can. */
export function reviewBlock(f: ReviewItemFacts): ReviewBlock | null {
  if (
    f.fulfillment_mode === 'appointment' ||
    f.fulfillment_type === 'service' ||
    f.product_type === 'service'
  ) {
    return 'service';
  }
  if (f.has_review) return 'already_reviewed';
  const gone =
    Number(f.refunded_quantity ?? 0) + Number(f.cancelled_quantity ?? 0) >=
    Number(f.quantity ?? 0);
  if (
    ['cancelled', 'refunded', 'failed', 'payment_failed'].includes(
      f.order_status,
    ) ||
    ['cancelled', 'refunded'].includes(f.item_status) ||
    gone
  ) {
    return 'cancelled';
  }
  if (
    !(REVIEWABLE_ORDER_STATUSES as readonly string[]).includes(
      f.order_status,
    ) ||
    !(REVIEWABLE_ITEM_STATUSES as readonly string[]).includes(f.item_status)
  ) {
    return 'not_delivered';
  }
  if (!f.product_id || f.product_deleted || f.product_removed)
    return 'product_unavailable';
  return null;
}

/**
 * The name shown with a public review: first name and last initial
 * ("Ada O."), never the username, email or anything else on the account.
 */
export function reviewerName(
  first?: string | null,
  last?: string | null,
): string {
  const clean = (s?: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
  const f = clean(first).split(' ')[0];
  const l = clean(last);
  if (!f) return 'Ojalanta customer';
  const name = f.charAt(0).toUpperCase() + f.slice(1, 40);
  return l ? `${name} ${l.charAt(0).toUpperCase()}.` : name;
}

/** Review text as stored: trimmed, at most two blank lines in a row; empty is null. */
export function cleanReviewText(s?: string | null): string | null {
  if (s === undefined || s === null) return null;
  const t = String(s)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return t.length ? t : null;
}

export type ReviewSort = 'newest' | 'highest' | 'lowest';
export const REVIEW_SORTS: readonly ReviewSort[] = [
  'newest',
  'highest',
  'lowest',
];

/** ORDER BY for a review list (alias r): ties fall back to newest, then id. */
export function reviewOrderSql(sort?: string, alias = 'r'): string {
  const newest = `${alias}."created_at" DESC, ${alias}."id" DESC`;
  switch (sort) {
    case 'highest':
      return `${alias}."rating" DESC, ${newest}`;
    case 'lowest':
      return `${alias}."rating" ASC, ${newest}`;
    default:
      return newest;
  }
}

/** Star counts as { 5: n, 4: n, ..., 1: n } from rating_count_1..5. */
export function distributionOf(
  row: Record<string, unknown> | null | undefined,
): Record<1 | 2 | 3 | 4 | 5, number> {
  const n = (k: string) => Number(row?.[k] ?? 0) || 0;
  return {
    5: n('rating_count_5'),
    4: n('rating_count_4'),
    3: n('rating_count_3'),
    2: n('rating_count_2'),
    1: n('rating_count_1'),
  };
}
