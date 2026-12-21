import { loggablePath } from './loggable-path';

describe('loggablePath', () => {
  it.each([
    ['/api/v1/downloads/dl_abc123secret', '/api/v1/downloads/[redacted]'],
    ['/api/downloads/dl_abc123secret?x=1', '/api/downloads/[redacted]'],
    ['/api/v1/payments/flutterwave/verify?tx_ref=CHK-1&transaction_id=9', '/api/v1/payments/flutterwave/verify'],
    ['/api/v1/orders/12/downloads', '/api/v1/orders/12/downloads'],
    ['/api/v1/products?search=shoes', '/api/v1/products'],
  ])('%s -> %s', (input, expected) => {
    expect(loggablePath(input)).toBe(expected);
  });
});
