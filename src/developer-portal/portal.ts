import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import type { OpenAPIObject } from '@nestjs/swagger';

export const PORTAL_PATH = '/developers';

/** Where the portal's static files live (public/developers in the repository). */
export function portalDir(): string {
  return (
    process.env.DEVELOPER_PORTAL_DIR ||
    path.join(process.cwd(), 'public', 'developers')
  );
}

/**
 * The portal holds a developer's key and access token in page memory, so
 * it runs only its own code: no third-party scripts, styles, fonts or
 * requests (Scalar is served from here too), and it can't be framed.
 */
export const PORTAL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Scalar sets inline styles at runtime
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function portalHeaders(
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  res.setHeader('Content-Security-Policy', PORTAL_CSP);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()',
  );
  next();
}

/**
 * The Developer Portal at /developers: guides, the API reference (Scalar),
 * and the playground, plus the public OpenAPI document it reads. Must run
 * before the app is initialised (Nest's 404 handler comes last).
 */
export function setupDeveloperPortal(
  app: INestApplication,
  document: OpenAPIObject,
): void {
  const express = app as NestExpressApplication;
  const dir = portalDir();
  const index = path.join(dir, 'index.html');
  const spec = JSON.stringify(document);

  express.use(PORTAL_PATH, portalHeaders);
  express.use(
    `${PORTAL_PATH}/openapi.json`,
    (req: Request, res: Response, next: NextFunction) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path !== '/')
        return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/json').send(spec);
    },
  );
  express.useStaticAssets(dir, {
    prefix: `${PORTAL_PATH}/`,
    index: false,
    redirect: false,
    fallthrough: true,
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  });
  // Pages (/developers, /developers/guides/…, /developers/reference/…): the single-page app
  express.use(
    PORTAL_PATH,
    (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (path.extname(req.path)) return next(); // a missing file stays a 404
      if (!fs.existsSync(index)) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(index);
    },
  );
}
