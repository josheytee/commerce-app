/**
 * The one place an order's money is worked out: checkout, the checkout
 * quote, order creation, the vendor ledger, refunds and sales reports all
 * use it, so what the customer is shown is what is charged and what the
 * vendor is credited.
 *
 * All arithmetic is in integer kobo, with each amount rounded once
 * (half up). Inputs and outputs at the edges are naira.
 *
 * Who owns each amount (decided by the platform, 2026-12-24):
 * - subtotal, VAT and delivery: the vendor (VAT and delivery are recorded
 *   separately so this can change later without touching old orders);
 * - platform fee: Ojalanta. Today it is always borne by the vendor, taken
 *   out of their earnings.
 */

/** Naira (number or decimal string) to integer kobo. */
export function toKobo(v: number | string | null | undefined): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Integer kobo to a naira decimal string, as stored in DECIMAL(12,2) columns. */
export function koboStr(k: number): string {
  const sign = k < 0 ? '-' : '';
  const abs = Math.abs(Math.round(k));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Integer kobo to naira as a number. */
export const koboToNaira = (k: number): number => Math.round(k) / 100;

/**
 * `amount × rate`, rounded half up to the kobo. The rate is a fraction
 * (0.075 for 7.5%) with at most four decimals, as stored.
 */
export function percentOf(amountKobo: number, rate: number): number {
  const bps = Math.round(rate * 10_000);
  if (!(bps > 0) || !(amountKobo > 0)) return 0;
  return Math.floor((amountKobo * bps + 5_000) / 10_000);
}

/**
 * Split `totalKobo` over lines in proportion to their weights, so the parts
 * add up exactly (largest remainder; ties go to the earlier line).
 */
export function allocate(totalKobo: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!weights.length) return [];
  if (!(sum > 0) || totalKobo === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (totalKobo * w) / sum);
  const parts = exact.map((x) => Math.floor(x));
  let left = totalKobo - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, r: x - Math.floor(x) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let j = 0; left > 0; j = (j + 1) % order.length, left--) parts[order[j].i]++;
  return parts;
}

export type FeeBearer = 'vendor' | 'customer';

export interface PriceLineInput {
  unitPrice: number | string;
  quantity: number;
}

export interface PriceOrderInput {
  lines: PriceLineInput[];
  /** VAT rate as a fraction (0.075). */
  vatRate: number;
  /** Platform commission as a fraction of the subtotal. */
  commissionRate: number;
  /** Delivery charge in naira (0 when not delivered). */
  shipping: number;
}

export interface PricedLine {
  totalKobo: number;
  taxKobo: number;
}

/** One order's money, all in kobo. */
export interface OrderCharges {
  lines: PricedLine[];
  subtotal: number;
  tax: number;
  shipping: number;
  vatRate: number;
  platformFee: number;
  platformFeeBearer: FeeBearer;
  /** Part of the platform fee added to the customer's total (0 while the vendor bears it). */
  customerFee: number;
  serviceCharge: number;
  /** What the customer pays. */
  total: number;
  /** What the vendor is credited when the order completes (before refunds). */
  vendorEarnings: number;
}

/**
 * Price one vendor order. VAT is worked out on the order's subtotal (as
 * before) and then shared over the lines, so each line records its part.
 */
export function priceOrder(input: PriceOrderInput): OrderCharges {
  const lineTotals = input.lines.map((l) => toKobo(l.unitPrice) * l.quantity);
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  const tax = percentOf(subtotal, input.vatRate);
  const lineTax = allocate(tax, lineTotals);
  const shipping = toKobo(input.shipping);
  const platformFee = percentOf(subtotal, input.commissionRate);
  const platformFeeBearer: FeeBearer = 'vendor';
  const customerFee = 0;
  const serviceCharge = 0;
  const total = subtotal + tax + shipping + customerFee + serviceCharge;
  const vendorEarnings = subtotal + tax + shipping - (platformFeeBearer === 'vendor' ? platformFee : 0);

  return {
    lines: lineTotals.map((totalKobo, i) => ({ totalKobo, taxKobo: lineTax[i] })),
    subtotal,
    tax,
    shipping,
    vatRate: input.vatRate,
    platformFee,
    platformFeeBearer,
    customerFee,
    serviceCharge,
    total,
    vendorEarnings: Math.max(0, vendorEarnings),
  };
}

/** The stored order figures the ledger and reports need. */
export interface StoredOrderMoney {
  total_amount: string | number;
  platform_fee: string | number;
  vendor_earnings?: string | number | null;
}

/**
 * The vendor's earnings recorded on an order. Orders from before
 * vendor_earnings was stored use the rule they were placed under: the
 * whole total less the platform fee.
 */
export function vendorEarningsKobo(order: StoredOrderMoney): number {
  if (order.vendor_earnings != null) return Math.max(0, toKobo(order.vendor_earnings));
  return Math.max(0, toKobo(order.total_amount) - toKobo(order.platform_fee));
}

/**
 * The vendor's part of `amountKobo` of what was paid for an order (a sale
 * credit or a refund debit): the same share of every naira the customer paid
 * or got back, from the order's own stored figures, never current settings.
 */
export function vendorPartOf(order: StoredOrderMoney, amountKobo: number): number {
  const total = toKobo(order.total_amount);
  if (!(total > 0) || amountKobo === 0) return 0;
  const earnings = Math.min(vendorEarningsKobo(order), total);
  if (amountKobo === total) return earnings;
  const sign = amountKobo < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(amountKobo) * earnings + Math.floor(total / 2)) / total);
}

/** SQL for an order's vendor earnings, for reports (alias `o` for orders). */
export const VENDOR_EARNINGS_SQL = `COALESCE(o.vendor_earnings, o.total_amount - o.platform_fee)`;

/** Session totals: the sums of the orders' own stored amounts. */
export function sumOrders(
  orders: Array<{
    subtotal: string | number;
    tax_amount: string | number;
    shipping_amount: string | number;
    total_amount: string | number;
  }>,
) {
  const k = { subtotal: 0, tax: 0, shipping: 0, total: 0 };
  for (const o of orders) {
    k.subtotal += toKobo(o.subtotal);
    k.tax += toKobo(o.tax_amount);
    k.shipping += toKobo(o.shipping_amount);
    k.total += toKobo(o.total_amount);
  }
  return {
    subtotal: koboStr(k.subtotal),
    tax_amount: koboStr(k.tax),
    shipping_amount: koboStr(k.shipping),
    total_amount: koboStr(k.total),
  };
}
