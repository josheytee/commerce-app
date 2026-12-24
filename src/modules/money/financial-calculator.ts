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
 * - platform fee: Ojalanta. Borne by the vendor (taken out of their
 *   earnings) or by the customer (added to the total), per the vendor's
 *   choice within platform policy. No VAT is charged on it.
 * - service charge: Ojalanta, when the platform turns it on. Borne by the
 *   customer (added to the total) or the vendor (out of their earnings).
 *   Separate from VAT and the platform fee; no VAT on it.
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
 * The instant payout fee on `amountKobo`: `rate` of it, at least `min` and
 * at most `max` naira, and never more than the amount itself. The vendor's
 * balance is debited the whole amount; the transfer sends amount − fee.
 */
export function instantPayoutFee(amountKobo: number, cfg: { fee_rate: number; fee_min: number; fee_max: number }): number {
  if (!(amountKobo > 0)) return 0;
  const fee = Math.min(Math.max(percentOf(amountKobo, cfg.fee_rate), toKobo(cfg.fee_min)), toKobo(cfg.fee_max));
  return Math.min(fee, amountKobo);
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
  /** Whether VAT applies to this line (platform tax rules); default true. */
  taxable?: boolean;
}

export interface ServiceChargeInput {
  /** Fraction of the subtotal. */
  rate: number;
  /** Naira per order. */
  fixed: number;
  bearer: FeeBearer;
}

export interface PriceOrderInput {
  lines: PriceLineInput[];
  /** VAT rate as a fraction (0.075). */
  vatRate: number;
  /** Platform commission as a fraction of the subtotal. */
  commissionRate: number;
  /** Delivery charge in naira (0 when not delivered). */
  shipping: number;
  /** Who pays the platform fee (default: the vendor). */
  platformFeeBearer?: FeeBearer;
  /** The service charge, when the platform has one on. */
  serviceCharge?: ServiceChargeInput | null;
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
  /** Who bore the service charge (null when there was none). */
  serviceChargeBearer: FeeBearer | null;
  /** What the customer pays. */
  total: number;
  /** What the vendor is credited when the order completes (before refunds). */
  vendorEarnings: number;
}

/**
 * Price one vendor order. VAT is worked out on the taxable part of the
 * subtotal and then shared over the taxable lines, so each line records its
 * part. The platform fee and service charge are on the whole subtotal.
 */
export function priceOrder(input: PriceOrderInput): OrderCharges {
  const lineTotals = input.lines.map((l) => toKobo(l.unitPrice) * l.quantity);
  const taxableTotals = input.lines.map((l, i) => (l.taxable === false ? 0 : lineTotals[i]));
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  const tax = percentOf(taxableTotals.reduce((a, b) => a + b, 0), input.vatRate);
  const lineTax = allocate(tax, taxableTotals);
  const shipping = toKobo(input.shipping);

  const platformFee = percentOf(subtotal, input.commissionRate);
  const platformFeeBearer: FeeBearer = input.platformFeeBearer ?? 'vendor';
  const customerFee = platformFeeBearer === 'customer' ? platformFee : 0;

  const sc = input.serviceCharge;
  const serviceCharge = sc && subtotal > 0 ? percentOf(subtotal, sc.rate) + toKobo(sc.fixed) : 0;
  const serviceChargeBearer: FeeBearer | null = serviceCharge > 0 ? sc!.bearer : null;

  const total =
    subtotal + tax + shipping + customerFee + (serviceChargeBearer === 'customer' ? serviceCharge : 0);
  const vendorEarnings =
    subtotal +
    tax +
    shipping -
    (platformFeeBearer === 'vendor' ? platformFee : 0) -
    (serviceChargeBearer === 'vendor' ? serviceCharge : 0);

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
    serviceChargeBearer,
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
