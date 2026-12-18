import { checkoutReferenceFromTxRef, toTxRef } from './tx-ref';

describe('tx_ref', () => {
  const ref = 'MKT-20261217-AB-R12CD';
  it('uses the checkout reference for the first attempt', () => {
    expect(toTxRef(ref, 1)).toBe(ref);
  });
  it('round-trips retries, even when the nanoid contains "-R"', () => {
    expect(checkoutReferenceFromTxRef(ref)).toBe(ref);
    expect(checkoutReferenceFromTxRef(toTxRef(ref, 3))).toBe(ref);
  });
  it('leaves unknown formats unchanged', () => {
    expect(checkoutReferenceFromTxRef('something-else')).toBe('something-else');
  });
});
