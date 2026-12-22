import { createHash, randomBytes } from 'crypto';

/**
 * Opaque bearer tokens. They carry no data; the session row they hash to
 * is the authority, so revoking the row revokes the token at once.
 * The prefixes make leaked tokens easy to spot (and to secret-scan).
 */
export const ACCESS_PREFIX = 'oat_';
export const REFRESH_PREFIX = 'ort_';

export function newToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** ACCESS_TOKEN_TTL_MINUTES, default 60. */
export const accessTtlMs = () => envNumber('ACCESS_TOKEN_TTL_MINUTES', 60) * 60_000;
/** REFRESH_TOKEN_TTL_DAYS, default 30. */
export const refreshTtlMs = () => envNumber('REFRESH_TOKEN_TTL_DAYS', 30) * 86_400_000;
