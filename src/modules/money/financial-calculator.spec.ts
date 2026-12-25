import {
  allocate,
  koboStr,
  percentOf,
  priceOrder,
  sumOrders,
  toKobo,
  vendorEarningsKobo,
  vendorPartOf,
} from './financial-calculator';

describe('financial calculator', () => {
  describe('kobo helpers', () => {
    it('converts naira to kobo and back without float drift', () => {
      expect(toKobo('2499.99')).toBe(249999);
      expect(toKobo(0.1 + 0.2)).toBe(30);
      expect(toKobo(null)).toBe(0);
      expect(koboStr(249999)).toBe('2499.99');
      expect(koboStr(5)).toBe('0.05');
      expect(koboStr(-1050)).toBe('-10.50');
      expect(koboStr(0)).toBe('0.00');
    });

    it('takes a percentage rounded half up, in whole kobo', () => {
      expect(percentOf(2749997, 0.075)).toBe(206250); // 2062.49775 → 2062.50
      expect(percentOf(20, 0.075)).toBe(2); // 1.5 kobo → 2
      expect(percentOf(100000, 0.1)).toBe(10000);
      expect(percentOf(100000, 0)).toBe(0);
      expect(percentOf(0, 0.075)).toBe(0);
    });

    it('allocates an amount over lines so the parts add up exactly', () => {
      expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
      expect(allocate(206250, [2000000, 749997])).toEqual([150000, 56250]);
      expect(allocate(0, [5, 5])).toEqual([0, 0]);
      expect(allocate(7, [0, 0])).toEqual([0, 0]);
      const parts = allocate(99999, [3, 7, 11, 13]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(99999);
    });
  });

  describe('priceOrder', () => {
    it('prices as before: VAT on the subtotal, commission out of the vendor', () => {
      const c = priceOrder({
        lines: [{ unitPrice: '10000.00', quantity: 2 }, { unitPrice: 2499.99, quantity: 3 }],
        vatRate: 0.075,
        commissionRate: 0.1,
        shipping: 1500,
      });
      expect(c.subtotal).toBe(2749997);
      expect(c.tax).toBe(206250);
      expect(c.shipping).toBe(150000);
      expect(c.total).toBe(2749997 + 206250 + 150000);
      expect(c.platformFee).toBe(275000); // 10% of 27499.97 = 2749.997 → 2750.00
      expect(c.platformFeeBearer).toBe('vendor');
      expect(c.customerFee).toBe(0);
      expect(c.serviceCharge).toBe(0);
      // The vendor keeps everything paid but the fee (VAT and delivery stay with them)
      expect(c.vendorEarnings).toBe(c.total - c.platformFee);
      // Each line records its share of the VAT, and the shares add up
      expect(c.lines.map((l) => l.totalKobo)).toEqual([2000000, 749997]);
      expect(c.lines.reduce((a, l) => a + l.taxKobo, 0)).toBe(c.tax);
    });

    it('a free order has no tax and no fee', () => {
      const c = priceOrder({ lines: [{ unitPrice: 0, quantity: 1 }], vatRate: 0.075, commissionRate: 0.1, shipping: 0 });
      expect([c.subtotal, c.tax, c.platformFee, c.total, c.vendorEarnings]).toEqual([0, 0, 0, 0, 0]);
    });
  });

  describe('vendor share of an order', () => {
    const order = { total_amount: '1000.00', platform_fee: '100.00' };

    it('uses the recorded earnings, or total − fee for orders from before it was recorded', () => {
      expect(vendorEarningsKobo(order)).toBe(90000);
      expect(vendorEarningsKobo({ ...order, vendor_earnings: '850.00' })).toBe(85000);
      expect(vendorEarningsKobo({ ...order, vendor_earnings: null })).toBe(90000);
    });

    it('the whole order credits exactly the earnings; parts are pro rata', () => {
      expect(vendorPartOf(order, 100000)).toBe(90000);
      expect(vendorPartOf(order, 50000)).toBe(45000);
      expect(vendorPartOf(order, 33333)).toBe(30000); // 29999.7 → 30000
      expect(vendorPartOf(order, -50000)).toBe(-45000);
      expect(vendorPartOf({ total_amount: 0, platform_fee: 0 }, 100)).toBe(0);
    });

    it('matches the old ratio formula for orders from before', () => {
      const old = (paid: number, o: { total_amount: string; platform_fee: string }) =>
        Math.round(paid * ((Number(o.total_amount) - Number(o.platform_fee)) / Number(o.total_amount)) * 100);
      const cases = [
        { total_amount: '34562.47', platform_fee: '2750.00' },
        { total_amount: '5375.00', platform_fee: '500.00' },
        { total_amount: '1234.56', platform_fee: '99.99' },
      ];
      for (const o of cases) {
        for (const paid of [Number(o.total_amount), 1000, 0.01, 777.77]) {
          expect(vendorPartOf(o, toKobo(paid))).toBe(old(paid, o));
        }
      }
    });

    it('refunds never take back more than the order earned', () => {
      const o = { total_amount: '100.00', platform_fee: '10.00', vendor_earnings: '150.00' };
      expect(vendorPartOf(o, 10000)).toBe(10000);
    });
  });

  it('session totals are the sums of the orders', () => {
    expect(
      sumOrders([
        { subtotal: '20000.00', tax_amount: '1500.00', shipping_amount: '1500.00', total_amount: '23000.00' },
        { subtotal: '7499.97', tax_amount: '562.50', shipping_amount: '3500.00', total_amount: '11562.47' },
      ]),
    ).toEqual({ subtotal: '27499.97', tax_amount: '2062.50', shipping_amount: '5000.00', total_amount: '34562.47' });
  });
});
