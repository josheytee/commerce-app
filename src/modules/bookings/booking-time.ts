/**
 * Booking times are local to Nigeria (West Africa Time, UTC+1, no daylight
 * saving), stored as a DATE plus TIME columns.
 */
export const LAGOS_OFFSET_MINUTES = 60;

/** 'HH:MM' or 'HH:MM:SS' → minutes since midnight. */
export function toMinutes(time: string): number {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + (m || 0);
}

/** Minutes since midnight → 'HH:MM'. */
export function toClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** The current local date ('YYYY-MM-DD') and minute of the day. */
export function lagosNow(now = new Date()): { date: string; minutes: number } {
  const local = new Date(now.getTime() + LAGOS_OFFSET_MINUTES * 60_000);
  return {
    date: local.toISOString().slice(0, 10),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

/** The UTC instant of a local date and time. */
export function lagosInstant(date: string, time: string): Date {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d) + (toMinutes(time) - LAGOS_OFFSET_MINUTES) * 60_000);
}

/** 0 = Sunday … 6 = Saturday, for a 'YYYY-MM-DD' date. */
export function weekdayOf(date: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** Whole days from one local date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date;
}
