/**
 * Settlement settings (platform_settings key `settlement`): when a vendor's
 * earnings become payable, the public holidays that are not business days,
 * the daily scheduled payout run, the hold after a payout account changes,
 * and the smallest payout.
 *
 * Until staff save anything, the defaults reproduce how payouts worked
 * before: a calendar hold of PAYOUT_HOLD_DAYS (default 7) after delivery,
 * no scheduled run, PAYOUT_ACCOUNT_COOLDOWN_HOURS (24) and PAYOUT_MINIMUM
 * (₦1,000). T+1 is hold { unit: 'business_days', days: 1 }.
 *
 * A change applies to earnings credited from then on; entries already in
 * the ledger keep the date they were given.
 */
import { BadRequestException } from '@nestjs/common';
import { Transaction } from 'sequelize';
import { PlatformSettingModel } from 'src/infrastructure/database/models/platform-setting.model';
import { addBusinessDays, lagosMidnight } from './business-days';

export const SETTLEMENT_SETTINGS_KEY = 'settlement';
export const SETTLEMENT_RUN_KEY = 'settlement_last_run';

export type HoldUnit = 'calendar_days' | 'business_days';

export interface SettlementSettings {
  /** How long after delivery (or completion) earnings become payable. */
  hold: { unit: HoldUnit; days: number };
  /** Public holidays (Lagos dates, YYYY-MM-DD) that are not business days. */
  holidays: string[];
  /** A daily run on business days that requests a payout of each vendor's available balance. Staff still approve each one. */
  scheduled_payouts: { enabled: boolean };
  /** Hours after a payout account changes before money may be sent to it. */
  payout_account_hold_hours: number;
  /** The smallest payout, in naira. */
  minimum_payout: number;
  /**
   * Instant payouts: a vendor staff have enabled may ask for their available
   * balance now, for a fee, instead of waiting for the next scheduled run.
   * Staff still approve it; it goes to the front of the queue.
   */
  instant: {
    enabled: boolean;
    /** Fraction of the amount. */
    fee_rate: number;
    /** Naira. */
    fee_min: number;
    fee_max: number;
  };
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Nigerian public holidays with fixed dates, plus Good Friday and Easter
 * Monday 2027, as a starting list. Holidays set by the moon (Eid) and days
 * the government moves or adds are not here: staff add them each year.
 */
export const STARTING_HOLIDAYS = [
  '2026-12-25',
  '2026-12-26',
  '2027-01-01',
  '2027-03-26',
  '2027-03-29',
  '2027-05-01',
  '2027-06-12',
  '2027-10-01',
  '2027-12-25',
  '2027-12-26',
];

export function defaultSettlementSettings(): SettlementSettings {
  return {
    hold: { unit: 'calendar_days', days: envNumber('PAYOUT_HOLD_DAYS', 7) },
    holidays: [...STARTING_HOLIDAYS],
    scheduled_payouts: { enabled: false },
    payout_account_hold_hours: envNumber('PAYOUT_ACCOUNT_COOLDOWN_HOURS', 24),
    minimum_payout: envNumber('PAYOUT_MINIMUM', 1000),
    instant: { enabled: false, fee_rate: 0.01, fee_min: 100, fee_max: 2000 },
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** Merge a stored or submitted value over a base and check it; 400s name the field. */
export function normaliseSettlementSettings(
  input: unknown,
  base: SettlementSettings = defaultSettlementSettings(),
): SettlementSettings {
  const src = (input && typeof input === 'object' ? input : {}) as any;
  const hold = { ...base.hold, ...(src.hold ?? {}) };
  const scheduled = { ...base.scheduled_payouts, ...(src.scheduled_payouts ?? {}) };
  const holidays = src.holidays ?? base.holidays;
  const accountHold = src.payout_account_hold_hours ?? base.payout_account_hold_hours;
  const minimum = src.minimum_payout ?? base.minimum_payout;
  const instant = { ...base.instant, ...(src.instant ?? {}) };
  const bad = (field: string, why: string) => {
    throw new BadRequestException(`${field}: ${why}`);
  };

  if (hold.unit !== 'calendar_days' && hold.unit !== 'business_days') {
    bad('hold.unit', "must be 'calendar_days' or 'business_days'");
  }
  if (!Number.isInteger(hold.days) || hold.days < 0 || hold.days > 60) bad('hold.days', 'must be a whole number from 0 to 60');
  if (hold.unit === 'business_days' && hold.days < 1) bad('hold.days', 'must be at least 1 business day');
  if (!Array.isArray(holidays) || holidays.length > 200 || holidays.some((d: unknown) => !isDate(d))) {
    bad('holidays', 'must be a list of dates (YYYY-MM-DD), at most 200');
  }
  if (typeof scheduled.enabled !== 'boolean') bad('scheduled_payouts.enabled', 'must be true or false');
  if (typeof accountHold !== 'number' || !Number.isFinite(accountHold) || accountHold < 0 || accountHold > 720) {
    bad('payout_account_hold_hours', 'must be between 0 and 720');
  }
  if (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0 || minimum > 10_000_000) {
    bad('minimum_payout', 'must be between 0 and 10,000,000');
  }

  if (typeof instant.enabled !== 'boolean') bad('instant.enabled', 'must be true or false');
  if (typeof instant.fee_rate !== 'number' || !Number.isFinite(instant.fee_rate) || instant.fee_rate < 0 || instant.fee_rate > 0.2) {
    bad('instant.fee_rate', 'must be a fraction between 0 and 0.2');
  }
  for (const k of ['fee_min', 'fee_max'] as const) {
    if (typeof instant[k] !== 'number' || !Number.isFinite(instant[k]) || instant[k] < 0 || instant[k] > 1_000_000) {
      bad(`instant.${k}`, 'must be between 0 and 1,000,000');
    }
  }
  if (instant.fee_min > instant.fee_max) bad('instant.fee_min', 'must not be above fee_max');

  return {
    hold: { unit: hold.unit, days: hold.days },
    holidays: [...new Set(holidays as string[])].sort(),
    scheduled_payouts: { enabled: scheduled.enabled },
    payout_account_hold_hours: accountHold,
    minimum_payout: Math.round(minimum * 100) / 100,
    instant: {
      enabled: instant.enabled,
      fee_rate: Math.round(instant.fee_rate * 10_000) / 10_000,
      fee_min: Math.round(instant.fee_min * 100) / 100,
      fee_max: Math.round(instant.fee_max * 100) / 100,
    },
  };
}

export async function loadSettlementSettings(transaction?: Transaction): Promise<SettlementSettings> {
  const row = await PlatformSettingModel.findOne({ where: { key: SETTLEMENT_SETTINGS_KEY }, transaction });
  if (!row) return defaultSettlementSettings();
  try {
    return normaliseSettlementSettings(row.value);
  } catch {
    return defaultSettlementSettings();
  }
}

/**
 * When earnings credited at `creditedAt` become payable. Business days:
 * 00:00 Lagos time on the n-th business day after the credit's Lagos date
 * (T+1: delivered Friday afternoon, payable from Monday 00:00, or Tuesday
 * if Monday is a holiday).
 */
export function availableAt(creditedAt: Date, s: Pick<SettlementSettings, 'hold' | 'holidays'>): Date {
  if (s.hold.unit === 'business_days') return lagosMidnight(addBusinessDays(creditedAt, s.hold.days, s.holidays));
  return new Date(creditedAt.getTime() + s.hold.days * 86_400_000);
}

/** In words, for vendors: "1 business day after delivery". */
export function holdLabel(hold: SettlementSettings['hold']): string {
  if (hold.days === 0) return 'Immediately after delivery';
  const unit = hold.unit === 'business_days' ? 'business day' : 'day';
  return `${hold.days} ${unit}${hold.days === 1 ? '' : 's'} after delivery`;
}
