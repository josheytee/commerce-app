/**
 * Ojalanta's commission: a share of an order's item subtotal (not tax or
 * delivery). PLATFORM_COMMISSION_RATE (0–1, default 0.10) unless the
 * vendor has its own rate. The rate is frozen on each order.
 */
export function platformCommissionRate(): number {
  const rate = Number(process.env.PLATFORM_COMMISSION_RATE);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : 0.1;
}

export function commissionRateFor(vendor: { commission_rate?: string | number | null }): number {
  const own = vendor.commission_rate;
  if (own === null || own === undefined || own === '') return platformCommissionRate();
  const rate = Number(own);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : platformCommissionRate();
}
