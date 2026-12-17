import { stripVendorProtectedFields } from './create-vendor.dto';

describe('stripVendorProtectedFields', () => {
  it('removes fields a vendor must not set on itself', () => {
    const input = {
      business_name: 'Shop',
      status: 'active',
      is_verified: true,
      verified_at: new Date(),
      rating_average: 5,
      total_ratings: 1000,
      user_id: 99,
      is_default: true,
    };
    expect(stripVendorProtectedFields(input)).toEqual({ business_name: 'Shop' });
  });

  it('does not mutate the input', () => {
    const input = { business_name: 'Shop', is_verified: true };
    stripVendorProtectedFields(input);
    expect(input.is_verified).toBe(true);
  });
});
