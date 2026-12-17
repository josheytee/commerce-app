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

export function corsOptions(env: NodeJS.ProcessEnv = process.env): CorsOptions {
  return {
    origin: corsOrigins(env),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: 'Content-Type, Accept, Authorization, Idempotency-Key',
    exposedHeaders: 'Content-Range, X-Content-Range',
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
