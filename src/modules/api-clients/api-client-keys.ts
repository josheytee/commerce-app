import { createHash, randomBytes } from 'crypto';

export const PUBLISHABLE_PREFIX = 'pk_';
export const SECRET_PREFIX = 'sk_';

export const newPublishableKey = () => PUBLISHABLE_PREFIX + randomBytes(24).toString('base64url');
export const newSecretKey = () => SECRET_PREFIX + randomBytes(32).toString('base64url');
export const hashSecret = (key: string) => createHash('sha256').update(key).digest('hex');

/**
 * Normalises a browser origin (scheme://host[:port], no path). Only https,
 * or http for localhost while developing. Returns null when invalid.
 */
export function normaliseOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username) return null;
  return url.origin.toLowerCase();
}
