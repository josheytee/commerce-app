// What customers see of an order, its delivery progress, and its invoice.
// Orders carry marketplace and vendor internals (commission, fees, cost
// prices, KYC documents) that only the platform and the vendor may read.
import { orderItemName } from './order-item-name';

const plain = (x: any) => (x && typeof x.get === 'function' ? x.get({ plain: true }) : x);

const omit = (obj: any, keys: readonly string[]) => {
  if (!obj || typeof obj !== 'object') return obj;
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
};

/** Marketplace and vendor-internal fields on the order itself. */
const ORDER_PRIVATE = [
  'platform_fee', 'commission_rate', 'internal_notes', 'vendor_notes', 'version',
  // How the order's money splits between vendor and platform (customers see
  // only what they pay: customer_fee_amount, service_charge_amount, VAT)
  'vendor_earnings', 'platform_fee_bearer', 'service_charge_bearer',
  // A 6-digit handover code is quick to brute-force from its hash (as OrderModel.toJSON)
  'handover_code_hash', 'handover_code_attempts',
] as const;
/** Vendor fields for verification and payouts, not for buyers. */
const VENDOR_PRIVATE = [
  'tax_id', 'registration_number', 'document_type', 'document_url', 'commission_rate', 'platform_fee_bearer',
  'metadata', 'user_id', 'deleted_at',
] as const;
/** Payment-provider internals and idempotency keys. */
const SESSION_PRIVATE = ['idempotency_key', 'payment_metadata', 'cart_id', 'metadata', 'failure_code'] as const;
/** What the vendor paid for stock, and other back-office fields. */
const VARIANT_PRIVATE = ['cost_price', 'vendor_id', 'deleted_at'] as const;

const cleanVariant = (v: any) => {
  if (!v) return v;
  const out = omit(v, VARIANT_PRIVATE);
  if (out.product) out.product = omit(out.product, ['sales_count', 'views', 'vendor_id', 'deletedAt']);
  return out;
};

/** An order as its customer may see it (list, detail, search). */
export function customerOrderView(order: any) {
  const raw = plain(order);
  if (!raw) return raw;
  const o = omit(raw, ORDER_PRIVATE);
  // A service charge the vendor bore isn't the customer's; they see only what they paid
  if ('service_charge_amount' in o && raw.service_charge_bearer !== 'customer') o.service_charge_amount = '0.00';
  o.handover_code_active = !!raw.handover_code_hash;
  // Only the customer's own cancellation request is theirs to see
  o.metadata = o.metadata?.cancellation_request
    ? { cancellation_request: omit(o.metadata.cancellation_request, ['requested_by']) }
    : null;
  if (o.vendor) o.vendor = omit(o.vendor, VENDOR_PRIVATE);
  if (o.checkout_session) {
    const s = o.checkout_session;
    o.checkout_session = {
      ...omit(s, SESSION_PRIVATE),
      // The card/bank type is useful on a receipt; the rest of the provider payload is not
      payment_type: s.payment_metadata?.payment_type ?? null,
    };
  }
  if (Array.isArray(o.items)) {
    o.items = o.items.map((item: any) => ({
      ...item,
      product_variant_snapshot: cleanVariant(item.product_variant_snapshot),
      variant: cleanVariant(item.variant),
    }));
  }
  return o;
}

type HistoryRow = { status: string; created_at: Date | string };

/**
 * Where the order is: each status it reached and when, plus the courier
 * or rider details once it is on its way. Notes and who made each change
 * stay internal.
 */
export function orderTrackingView(order: any, history: HistoryRow[]) {
  const o = plain(order);
  const shipments = (o.shipments ?? []).map(plain);

  // History rows exist from when the lifecycle started logging; the order's
  // own timestamps cover older orders.
  const steps = new Map<string, string>();
  const add = (status: string, at: Date | string | null | undefined) => {
    if (!at) return;
    const iso = new Date(at).toISOString();
    const prev = steps.get(status);
    if (!prev || iso < prev) steps.set(status, iso);
  };
  add('placed', o.created_at);
  add('paid', o.paid_at ?? o.checkout_session?.paid_at);
  for (const h of history) add(h.status, h.created_at);
  add('confirmed', o.confirmed_at);
  add('shipped', o.shipped_at);
  add('delivered', o.delivered_at);
  add('completed', o.completed_at);
  add('cancelled', o.cancelled_at);
  for (const s of shipments) {
    add('rider_assigned', s.rider_assigned_at);
    add('picked_up', s.picked_up_at);
  }
  const timeline = [...steps.entries()]
    .filter(([status]) => status !== 'pending_payment')
    .map(([status, at]) => ({ status, at }))
    .sort((a, b) => a.at.localeCompare(b.at));

  return {
    order_id: o.id,
    order_reference: o.order_reference,
    checkout_reference: o.checkout_session?.checkout_reference,
    status: o.status,
    fulfillment_mode: o.fulfillment_mode,
    timeline,
    items: (o.items ?? []).map((item: any) => ({
      item_id: item.id,
      product_name: orderItemName(item.product_variant_snapshot),
      quantity: item.quantity,
      status: item.status,
    })),
    shipments: shipments.map((s: any) => ({
      tracking_number: s.tracking_number,
      carrier: s.carrier,
      tracking_url: s.tracking_url,
      status: s.status,
      estimated_delivery: s.estimated_delivery,
      delivered_at: s.actual_delivery,
      // The rider's first name only; their phone and location stay with the vendor
      rider: s.rider ? { name: String(s.rider.name ?? '').split(' ')[0] || null } : null,
      rider_assigned_at: s.rider_assigned_at ?? null,
      picked_up_at: s.picked_up_at ?? null,
      events: (s.events ?? []).map((e: any) => ({
        timestamp: e.created_at,
        status: e.status,
        location: e.location,
        description: e.description,
      })),
    })),
  };
}

const money = (v: unknown) => Number(v ?? 0).toFixed(2);

const addressLines = (a: any): string[] => {
  if (!a) return [];
  return [
    a.street ?? a.address_line1,
    a.address_line2,
    [a.city?.name ?? a.city, a.state?.name ?? a.state].filter(Boolean).join(', '),
    a.postal_code,
    a.country?.name ?? a.country,
  ].filter((x) => typeof x === 'string' && x.trim() !== '');
};

/** Invoice numbers follow the order reference: ORD-20261217-Z9LUNKF4 → INV-20261217-Z9LUNKF4. */
export const invoiceNumber = (orderReference: string) => `INV-${orderReference.replace(/^ORD-/, '')}`;

/**
 * The invoice for a paid order, issued by the vendor (the seller) to the
 * customer. Every amount is the order's own; nothing is recalculated.
 * Returns null while the order is unpaid.
 */
export function orderInvoice(order: any) {
  const o = plain(order);
  const paidAt = o.paid_at ?? o.checkout_session?.paid_at;
  if (!paidAt) return null;

  const vendor = o.vendor ?? {};
  const store = o.store ?? {};
  const customer = o.customer_snapshot ?? {};
  const total = Number(o.total_amount ?? 0);
  const paid = Number(o.amount_paid ?? 0);

  return {
    invoice_number: invoiceNumber(o.order_reference),
    issued_at: new Date(paidAt).toISOString(),
    currency: o.currency ?? 'NGN',
    status: Number(o.amount_refunded ?? 0) >= total && total > 0 ? 'refunded' : paid >= total ? 'paid' : 'part_paid',
    order: {
      id: o.id,
      reference: o.order_reference,
      placed_at: o.created_at,
      status: o.status,
      fulfillment_mode: o.fulfillment_mode,
    },
    seller: {
      business_name: vendor.business_name ?? o.store_snapshot?.vendor_name ?? null,
      email: vendor.business_email ?? null,
      phone: vendor.business_phone ?? null,
      // Shown on invoices so buyers can claim the tax; absent when the vendor has none
      tax_id: vendor.tax_id ?? null,
      registration_number: vendor.registration_number ?? null,
      store_name: store.name ?? o.store_snapshot?.name ?? null,
      address: addressLines(store.address),
    },
    buyer: {
      name: customer.name ?? o.billing_address_snapshot?.name ?? null,
      email: customer.email ?? null,
      phone: customer.phone ?? o.billing_address_snapshot?.phone ?? null,
      billing_address: addressLines(o.billing_address_snapshot),
      shipping_address: o.fulfillment_mode === 'delivery' ? addressLines(o.shipping_address_snapshot) : [],
    },
    lines: (o.items ?? []).map((item: any) => ({
      description: orderItemName(item.product_variant_snapshot),
      sku: item.product_variant_snapshot?.sku ?? null,
      quantity: item.quantity,
      unit_price: money(item.unit_price),
      discount: money(item.discount_amount),
      tax: money(item.tax_amount),
      total: money(item.total_price),
    })),
    totals: {
      subtotal: money(o.subtotal),
      discount: money(o.discount_amount),
      shipping: money(o.shipping_amount),
      handling_fee: money(o.handling_fee),
      // What the customer paid of the platform fee and service charge (0 when the vendor bore them)
      customer_fee: money(o.customer_fee_amount),
      service_charge: money(o.service_charge_bearer === 'customer' ? o.service_charge_amount : 0),
      tax: money(o.tax_amount),
      // VAT rate applied (fraction); null on orders from before it was recorded
      vat_rate: o.vat_rate == null ? null : Number(o.vat_rate).toFixed(4),
      total: money(o.total_amount),
      amount_paid: money(o.amount_paid),
      amount_refunded: money(o.amount_refunded),
      amount_due: money(Math.max(0, total - paid)),
    },
    payment: {
      provider: o.checkout_session?.payment_provider ?? null,
      method: o.checkout_session?.payment_metadata?.payment_type ?? null,
      reference: o.checkout_session?.checkout_reference ?? null,
      paid_at: new Date(paidAt).toISOString(),
    },
    marketplace: 'Ojalanta',
  };
}
