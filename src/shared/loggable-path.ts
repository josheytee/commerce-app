/**
 * The request path as it may appear in logs: no query string (references
 * and tokens travel there), and path segments that are secrets themselves
 * (download links) replaced.
 */
const SECRET_SEGMENTS: RegExp[] = [
  // GET /downloads/:token: the token is the whole authorisation.
  /^((?:\/api)?(?:\/v\d+)?\/downloads\/)[^/]+/,
];

export function loggablePath(url: string | undefined): string {
  let path = (url ?? '').split('?')[0];
  for (const re of SECRET_SEGMENTS) path = path.replace(re, '$1[redacted]');
  return path;
}
