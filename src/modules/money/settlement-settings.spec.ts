import { BadRequestException } from '@nestjs/common';
import { addBusinessDays, businessDayOnOrAfter, isBusinessDay, lagosDateOf, lagosMidnight } from './business-days';
import { instantPayoutFee } from './financial-calculator';
import { availableAt, defaultSettlementSettings, holdLabel, normaliseSettlementSettings } from './settlement-settings';

const T1 = { hold: { unit: 'business_days' as const, days: 1 }, holidays: [] as string[] };

describe('business days (Lagos)', () => {
  it('reads the Lagos date of an instant (UTC+1)', () => {
    expect(lagosDateOf(new Date('2027-01-04T22:59:59Z'))).toBe('2027-01-04');
    expect(lagosDateOf(new Date('2027-01-04T23:00:00Z'))).toBe('2027-01-05');
    expect(lagosMidnight('2027-01-05').toISOString()).toBe('2027-01-04T23:00:00.000Z');
  });

  it('skips weekends and holidays', () => {
    expect(isBusinessDay('2027-01-08', [])).toBe(true); // Friday
    expect(isBusinessDay('2027-01-09', [])).toBe(false); // Saturday
    expect(isBusinessDay('2027-01-01', ['2027-01-01'])).toBe(false);
    // Friday -> Monday; Friday before a holiday Monday -> Tuesday
    expect(addBusinessDays(new Date('2027-01-08T14:00:00Z'), 1, [])).toBe('2027-01-11');
    expect(addBusinessDays(new Date('2027-01-08T14:00:00Z'), 1, ['2027-01-11'])).toBe('2027-01-12');
    expect(addBusinessDays(new Date('2027-01-09T10:00:00Z'), 1, [])).toBe('2027-01-11'); // Saturday
    expect(addBusinessDays(new Date('2027-01-04T10:00:00Z'), 3, [])).toBe('2027-01-07');
    expect(businessDayOnOrAfter(new Date('2027-01-09T10:00:00Z'), [])).toBe('2027-01-11');
  });

  it('a day near midnight belongs to its Lagos date', () => {
    // 23:30 UTC on Thursday is 00:30 Friday in Lagos: T+1 is Monday
    expect(addBusinessDays(new Date('2027-01-07T23:30:00Z'), 1, [])).toBe('2027-01-11');
  });
});

describe('availableAt', () => {
  it('T+1: 00:00 Lagos on the next business day', () => {
    expect(availableAt(new Date('2027-01-08T14:00:00Z'), T1).toISOString()).toBe('2027-01-10T23:00:00.000Z');
    expect(availableAt(new Date('2027-01-04T09:00:00Z'), T1).toISOString()).toBe('2027-01-04T23:00:00.000Z');
  });

  it('calendar days: the old hold, to the millisecond', () => {
    const at = new Date('2027-01-04T09:00:00Z');
    const s = { hold: { unit: 'calendar_days' as const, days: 7 }, holidays: [] };
    expect(availableAt(at, s).getTime() - at.getTime()).toBe(7 * 86_400_000);
    expect(availableAt(at, { ...s, hold: { unit: 'calendar_days', days: 0 } }).getTime()).toBe(at.getTime());
  });
});

describe('settlement settings', () => {
  it('defaults keep today\'s behaviour', () => {
    const d = defaultSettlementSettings();
    expect(d.hold).toEqual({ unit: 'calendar_days', days: 7 });
    expect(d.scheduled_payouts.enabled).toBe(false);
    expect(d.payout_account_hold_hours).toBe(24);
    expect(d.minimum_payout).toBe(1000);
  });

  it('merges, sorts and de-duplicates holidays', () => {
    const s = normaliseSettlementSettings({ hold: { unit: 'business_days', days: 1 }, holidays: ['2027-05-01', '2027-01-01', '2027-01-01'] });
    expect(s.hold).toEqual({ unit: 'business_days', days: 1 });
    expect(s.holidays).toEqual(['2027-01-01', '2027-05-01']);
  });

  it.each([
    [{ hold: { unit: 'weeks', days: 1 } }, 'hold.unit'],
    [{ hold: { unit: 'business_days', days: 0 } }, 'hold.days'],
    [{ hold: { unit: 'calendar_days', days: 1.5 } }, 'hold.days'],
    [{ holidays: ['2027-02-30'] }, 'holidays'],
    [{ holidays: ['2027-13-01'] }, 'holidays'],
    [{ holidays: '2027-01-01' }, 'holidays'],
    [{ scheduled_payouts: { enabled: 'yes' } }, 'scheduled_payouts.enabled'],
    [{ payout_account_hold_hours: -1 }, 'payout_account_hold_hours'],
    [{ minimum_payout: 'lots' }, 'minimum_payout'],
    [{ instant: { enabled: 'on' } }, 'instant.enabled'],
    [{ instant: { fee_rate: 0.5 } }, 'instant.fee_rate'],
    [{ instant: { fee_min: 3000, fee_max: 2000 } }, 'instant.fee_min'],
  ])('rejects %j naming %s', (input, field) => {
    let error: unknown;
    try {
      normaliseSettlementSettings(input);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message.startsWith(`${field}:`)).toBe(true);
  });

  it('labels the hold for vendors', () => {
    expect(holdLabel({ unit: 'business_days', days: 1 })).toBe('1 business day after delivery');
    expect(holdLabel({ unit: 'calendar_days', days: 7 })).toBe('7 days after delivery');
    expect(holdLabel({ unit: 'calendar_days', days: 0 })).toBe('Immediately after delivery');
  });
});

describe('instant payouts', () => {
  const rule = { fee_rate: 0.01, fee_min: 100, fee_max: 2000 };

  it('are off by default, with a 1% fee between ₦100 and ₦2,000', () => {
    expect(defaultSettlementSettings().instant).toEqual({ enabled: false, ...rule });
  });

  it('fee: the rate, at least the minimum, at most the maximum, never above the amount (kobo)', () => {
    expect(instantPayoutFee(5_000_000, rule)).toBe(50_000); // ₦50,000 -> ₦500
    expect(instantPayoutFee(500_000, rule)).toBe(10_000); // ₦5,000 -> ₦50, raised to ₦100
    expect(instantPayoutFee(50_000_000, rule)).toBe(200_000); // ₦500,000 -> ₦5,000, capped at ₦2,000
    expect(instantPayoutFee(5_000, rule)).toBe(5_000); // ₦50 -> the whole amount
    expect(instantPayoutFee(1_234_567, rule)).toBe(12_346); // half up
    expect(instantPayoutFee(0, rule)).toBe(0);
  });
});
