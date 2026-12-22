import { FlutterwavePaymentProvider } from './flutterwave.provider';

describe('FlutterwavePaymentProvider.isValidWebhookSignature', () => {
  const original = process.env.FLUTTERWAVE_SECRET_HASH;
  afterEach(() => (process.env.FLUTTERWAVE_SECRET_HASH = original));
  const provider = new FlutterwavePaymentProvider();

  it('accepts only the configured hash', () => {
    process.env.FLUTTERWAVE_SECRET_HASH = 'my-hash';
    expect(provider.isValidWebhookSignature('my-hash')).toBe(true);
    expect(provider.isValidWebhookSignature('my-hasx')).toBe(false);
    expect(provider.isValidWebhookSignature(undefined)).toBe(false);
  });

  it('rejects everything when no hash is configured', () => {
    delete process.env.FLUTTERWAVE_SECRET_HASH;
    expect(provider.isValidWebhookSignature('')).toBe(false);
    expect(provider.isValidWebhookSignature('anything')).toBe(false);
  });
});
