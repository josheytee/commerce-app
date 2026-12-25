/**
 * Lagos business days, for settlement. Lagos is UTC+1 all year (no daylight
 * saving), so a Lagos date is the UTC date of (instant + 1 h). Weekends are
 * Saturday and Sunday; public holidays come from the staff-maintained list
 * in the settlement settings (YYYY-MM-DD).
 */
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The Lagos calendar date (YYYY-MM-DD) of an instant. */
export function lagosDateOf(instant: Date): string {
  return new Date(instant.getTime() + HOUR).toISOString().slice(0, 10);
}

/** 00:00 in Lagos on a date. */
export function lagosMidnight(date: string): Date {
  return new Date(`${date}T00:00:00+01:00`);
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

export function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

export function isBusinessDay(date: string, holidays: Iterable<string>): boolean {
  return !isWeekend(date) && !new Set(holidays).has(date);
}

/**
 * The Lagos date n business days after the date of `from` (n ≥ 1). The day
 * itself never counts: something delivered on a Monday is one business day
 * old on Tuesday. Stops after a year in case the holiday list is absurd.
 */
export function addBusinessDays(from: Date, n: number, holidays: Iterable<string>): string {
  const off = new Set(holidays);
  let date = lagosDateOf(from);
  let counted = 0;
  for (let i = 0; i < 366 && counted < n; i++) {
    date = addDays(date, 1);
    if (!isWeekend(date) && !off.has(date)) counted++;
  }
  return date;
}

/** The next business day on or after the Lagos date of `from`. */
export function businessDayOnOrAfter(from: Date, holidays: Iterable<string>): string {
  const off = new Set(holidays);
  let date = lagosDateOf(from);
  for (let i = 0; i < 366 && (isWeekend(date) || off.has(date)); i++) date = addDays(date, 1);
  return date;
}
