import { Logger } from '@nestjs/common';

/**
 * In-process background jobs (setInterval sweeps). Each run goes through
 * runJob(), which:
 * - never lets an error escape: a rejected sweep used to be an unhandled
 *   rejection, which ends a Node 22 process (the whole API) - now it is
 *   logged and the next tick retries;
 * - records a heartbeat that GET /health reports, so a host that sleeps or a
 *   stuck job shows up as "stale".
 */
interface JobState {
  intervalMs: number;
  registeredAt: number;
  lastStartedAt?: number;
  lastSucceededAt?: number;
  lastFailedAt?: number;
  lastError?: string;
  failuresInARow: number;
}

const jobs = new Map<string, JobState>();
const logger = new Logger('Jobs');

/** Starts a job every intervalMs. Returns the timer (unref'd) to clear on shutdown. */
export function scheduleJob(name: string, intervalMs: number, run: () => Promise<unknown>): NodeJS.Timeout {
  jobs.set(name, { intervalMs, registeredAt: Date.now(), failuresInARow: 0 });
  const timer = setInterval(() => void runJob(name, run), intervalMs);
  timer.unref();
  return timer;
}

/** One run of a job; resolves either way. */
export async function runJob(name: string, run: () => Promise<unknown>): Promise<void> {
  const state = jobs.get(name);
  if (state) state.lastStartedAt = Date.now();
  try {
    await run();
    if (state) {
      state.lastSucceededAt = Date.now();
      state.failuresInARow = 0;
    }
  } catch (error) {
    const message = ((error as Error)?.message ?? String(error)).slice(0, 300);
    if (state) {
      state.lastFailedAt = Date.now();
      state.lastError = message;
      state.failuresInARow++;
    }
    logger.error(`${name} failed${state ? ` (${state.failuresInARow} in a row)` : ''}: ${message}`, (error as Error)?.stack);
  }
}

export interface JobReport {
  name: string;
  interval_seconds: number;
  last_succeeded_at: string | null;
  last_failed_at: string | null;
  last_error: string | null;
  failures_in_a_row: number;
  /** No success within three intervals of the last success (or of start). */
  stale: boolean;
}

export function jobReports(now = Date.now()): JobReport[] {
  return [...jobs.entries()].map(([name, s]) => ({
    name,
    interval_seconds: Math.round(s.intervalMs / 1000),
    last_succeeded_at: s.lastSucceededAt ? new Date(s.lastSucceededAt).toISOString() : null,
    last_failed_at: s.lastFailedAt ? new Date(s.lastFailedAt).toISOString() : null,
    last_error: s.lastError ?? null,
    failures_in_a_row: s.failuresInARow,
    stale: now - (s.lastSucceededAt ?? s.registeredAt) > 3 * s.intervalMs,
  }));
}

/** Tests only. */
export function resetJobsForTests(): void {
  jobs.clear();
}
