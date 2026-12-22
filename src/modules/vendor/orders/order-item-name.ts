/**
 * A display name for an order item from its snapshot. The snapshot is the
 * variant as it was at checkout, with its product under `product`.
 */
export function orderItemName(snapshot: any, fallback = 'Item'): string {
  const snap = snapshot ?? {};
  const product = snap.product?.name ?? snap.product_name;
  // "Default" is the placeholder name of a product's only variant, not a choice the buyer made
  const variant = /^default$/i.test(String(snap.variant_name ?? '').trim()) ? null : snap.variant_name;
  return [product, variant].filter(Boolean).join(' – ') || fallback;
}
