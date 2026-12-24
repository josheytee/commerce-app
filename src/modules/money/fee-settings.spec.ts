import { BadRequestException } from '@nestjs/common';
import { priceOrder } from './financial-calculator';
import {
  commissionRateOf,
  defaultFeeSettings,
  isTaxable,
  normaliseFeeSettings,
  platformFeeBearerFor,
  productKindOf,
} from './fee-settings';

describe('fee settings', () => {
  it('defaults match checkout before settings existed', () => {
    const d = defaultFeeSettings();
    expect(d.vat).toEqual({ rate: 0.075, exempt_product_kinds: [], exempt_category_ids: [] });
    expect(d.platform_fee.default_bearer).toBe('vendor');
    expect(d.platform_fee.vendor_can_choose).toBe(false);
    expect(d.service_charge.enabled).toBe(false);
  });

  it('validates every field and names the bad one', () => {
    const bad = (v: any, field: RegExp) => {
      expect(() => normaliseFeeSettings(v)).toThrow(BadRequestException);
      try {
        normaliseFeeSettings(v);
      } catch (e: any) {
        expect(e.message).toMatch(field);
      }
    };
    bad({ vat: { rate: 1.5 } }, /vat\.rate/);
    bad({ vat: { exempt_product_kinds: ['food'] } }, /exempt_product_kinds/);
    bad({ vat: { exempt_category_ids: [0] } }, /exempt_category_ids/);
    bad({ platform_fee: { min_rate: 0.3, max_rate: 0.2, default_rate: 0.25 } }, /min_rate/);
    bad({ platform_fee: { default_rate: 0.6 } }, /default_rate/);
    bad({ platform_fee: { default_bearer: 'platform' } }, /default_bearer/);
    bad({ service_charge: { bearer: 'nobody' } }, /bearer/);
    bad({ service_charge: { fixed: -1 } }, /fixed/);
    bad({ service_charge: { enabled: true, rate: 0, fixed: 0 } }, /service_charge/);
  });

  it('keeps rates to four decimals and drops duplicates', () => {
    const s = normaliseFeeSettings({
      vat: { rate: 0.075000001, exempt_product_kinds: ['service', 'service'], exempt_category_ids: [3, 1, 3] },
    });
    expect(s.vat).toEqual({ rate: 0.075, exempt_product_kinds: ['service'], exempt_category_ids: [1, 3] });
  });

  it('taxability by product kind and vendor category', () => {
    const s = normaliseFeeSettings({ vat: { exempt_product_kinds: ['service'], exempt_category_ids: [7] } });
    expect(productKindOf('variable')).toBe('physical');
    expect(isTaxable(s, 'simple', 1)).toBe(true);
    expect(isTaxable(s, 'service', 1)).toBe(false);
    expect(isTaxable(s, 'digital', 7)).toBe(false);
    expect(isTaxable(s, 'digital', null)).toBe(true);
  });

  it("the vendor's fee choice counts only when the platform lets vendors choose", () => {
    const locked = defaultFeeSettings();
    const open = normaliseFeeSettings({ platform_fee: { vendor_can_choose: true } });
    expect(platformFeeBearerFor(locked, { platform_fee_bearer: 'customer' })).toBe('vendor');
    expect(platformFeeBearerFor(open, { platform_fee_bearer: 'customer' })).toBe('customer');
    expect(platformFeeBearerFor(open, { platform_fee_bearer: null })).toBe('vendor');
  });

  it("a vendor's own commission, else the platform default", () => {
    const s = normaliseFeeSettings({ platform_fee: { default_rate: 0.12 } });
    expect(commissionRateOf(s, { commission_rate: null })).toBe(0.12);
    expect(commissionRateOf(s, { commission_rate: '0.0800' })).toBe(0.08);
  });
});

describe('priceOrder with fee choices', () => {
  const base = { lines: [{ unitPrice: 10000, quantity: 1 }], vatRate: 0.075, commissionRate: 0.1, shipping: 1500 };

  it('customer pays the platform fee: added to the total, not taken from the vendor', () => {
    const c = priceOrder({ ...base, platformFeeBearer: 'customer' });
    expect(c.customerFee).toBe(100000);
    expect(c.total).toBe(1000000 + 75000 + 150000 + 100000);
    expect(c.vendorEarnings).toBe(1000000 + 75000 + 150000);
  });

  it('vendor pays: the total is unchanged and the fee comes out of earnings', () => {
    const c = priceOrder({ ...base, platformFeeBearer: 'vendor' });
    expect(c.customerFee).toBe(0);
    expect(c.total).toBe(1225000);
    expect(c.vendorEarnings).toBe(1225000 - 100000);
  });

  it('service charge: separate from VAT and the fee; bearer decides who pays', () => {
    const sc = { rate: 0.02, fixed: 100, bearer: 'customer' as const };
    const cust = priceOrder({ ...base, serviceCharge: sc });
    expect(cust.serviceCharge).toBe(20000 + 10000);
    expect(cust.serviceChargeBearer).toBe('customer');
    expect(cust.tax).toBe(75000); // no VAT on the service charge
    expect(cust.total).toBe(1225000 + 30000);
    expect(cust.vendorEarnings).toBe(1225000 - 100000);

    const vend = priceOrder({ ...base, serviceCharge: { ...sc, bearer: 'vendor' } });
    expect(vend.total).toBe(1225000);
    expect(vend.vendorEarnings).toBe(1225000 - 100000 - 30000);
  });

  it('VAT only on taxable lines, shared over them', () => {
    const c = priceOrder({
      ...base,
      lines: [
        { unitPrice: 10000, quantity: 1, taxable: true },
        { unitPrice: 5000, quantity: 1, taxable: false },
      ],
    });
    expect(c.tax).toBe(75000);
    expect(c.lines.map((l) => l.taxKobo)).toEqual([75000, 0]);
    expect(c.platformFee).toBe(150000); // the fee is on the whole subtotal
  });

  it('nothing taxable, no service charge on an empty order', () => {
    const c = priceOrder({ ...base, lines: [{ unitPrice: 0, quantity: 1 }], serviceCharge: { rate: 0.1, fixed: 50, bearer: 'customer' } });
    expect([c.tax, c.serviceCharge, c.serviceChargeBearer]).toEqual([0, 0, null]);
  });
});
