/**
 * A display name for an order item from its snapshot. The snapshot is the
 * variant as it was at checkout, with its product under `product`.
 */
export function orderItemName(snapshot: any, fallback = 'Item'): string {
  const snap = snapshot ?? {};
  const product = snap.product?.name ?? snap.product_name;
  return [product, snap.variant_name].filter(Boolean).join(' – ') || fallback;
}
