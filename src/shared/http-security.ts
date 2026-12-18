import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { NextFunction, Request, Response } from 'express';

/**
 * Allowed browser origins, from CORS_ORIGINS (comma-separated, exact match,
 * e.g. "https://shop.example.com,https://admin.example.com").
 * Unset: any origin in development; no cross-origin browser access elsewhere.
 */
export function corsOrigins(env: NodeJS.ProcessEnv = process.env): CorsOptions['origin'] {
  const list = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (list.length) return list;
  return env.NODE_ENV === 'development';
}

/**
 * CORS: an origin is allowed if it is in CORS_ORIGINS (or anything, in
 * development with CORS_ORIGINS unset), or if `extraOrigin` says so
 * (origins registered by API clients, e.g. a vendor's own storefront).
 */
export function corsOptions(
  env: NodeJS.ProcessEnv = process.env,
  extraOrigin?: (origin: string) => Promise<boolean>,
): CorsOptions {
  const fixed = corsOrigins(env);
  return {
    origin: (origin, callback) => {
      if (!origin || fixed === true) return callback(null, true);
      const normalised = origin.toLowerCase().replace(/\/$/, '');
      if (Array.isArray(fixed) && fixed.includes(normalised)) return callback(null, true);
      if (!extraOrigin) return callback(null, false);
      extraOrigin(normalised).then(
        (ok) => callback(null, ok),
        () => callback(null, false),
      );
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: 'Content-Type, Accept, Authorization, Idempotency-Key, X-Client-Key, X-Request-Id',
    exposedHeaders: [
      'Content-Range',
      'X-Content-Range',
      'X-Request-Id',
      'Deprecation',
      'Link',
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
    ].join(', '),
    optionsSuccessStatus: 204,
  };
}

/**
 * User uploads are served from the API's own origin. Sandbox them so an
 * uploaded HTML/SVG file cannot run script in that origin (stored XSS).
 */
export function sandboxUploads(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}
