/**
 * Flutterwave needs a fresh tx_ref for each payment page, but a checkout can
 * be paid on a retry. The first attempt uses the checkout reference as-is;
 * retry n uses "<checkout reference>-R<n>".
 *
 * Checkout references are "MKT-YYYYMMDD-" + 8 nanoid characters, and nanoid
 * can itself produce "-", so the suffix is recognised by that fixed format
 * rather than by splitting on "-R".
 */
const CHECKOUT_REFERENCE = /^(MKT-\d{8}-[A-Za-z0-9_-]{8})(?:-R(\d+))?$/;

export function toTxRef(checkoutReference: string, attempt: number): string {
  return attempt <= 1 ? checkoutReference : `${checkoutReference}-R${attempt}`;
}

export function checkoutReferenceFromTxRef(txRef: string): string {
  return CHECKOUT_REFERENCE.exec(txRef)?.[1] ?? txRef;
}
