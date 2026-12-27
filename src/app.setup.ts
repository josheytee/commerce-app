import { INestApplication, ValidationPipe, VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { GLOBAL_VALIDATION_OPTIONS } from './shared/validation';
import { corsOptions, sandboxUploads } from './shared/http-security';
import { ApiClientService } from './modules/api-clients/api-client.service';
import { DomainsService } from './modules/vendor/domains/domains.service';
import { localMediaDir } from './modules/vendor/media/media-storage';

/**
 * HTTP behaviour shared by the server (main.ts) and the integration tests,
 * so tests exercise the same prefix, validation and security headers.
 */
export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;

  // Security headers. CSP is left to the uploads route below: this is a JSON
  // API, and a global CSP would break the Swagger UI. Resources stay
  // loadable cross-origin so the storefront can show uploaded images.
  express.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  // Behind a proxy (Render, a load balancer) the client IP is in
  // X-Forwarded-For: TRUST_PROXY=1 (hops) makes req.ip use it, which the
  // rate limits need. Unset: the socket address.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    express.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? true : trustProxy);
  }
  express.use('/uploads', sandboxUploads);
  // The same folder LocalMediaStorage writes to (MEDIA_LOCAL_DIR or ./uploads)
  express.useStaticAssets(localMediaDir(), { prefix: '/uploads/' });

  // CORS: the origins in CORS_ORIGINS, plus those registered by API
  // clients and every active custom shop domain (https only). See
  // shared/http-security.ts and modules/vendor/domains.
  const clients = app.get(ApiClientService, { strict: false });
  const domains = app.get(DomainsService, { strict: false });
  express.enableCors(
    corsOptions(
      process.env,
      async (origin) => (await clients.registeredOrigins()).has(origin) || (await domains.activeOrigins()).has(origin),
    ),
  );

  // Validate every request body/query against its DTO. Unknown properties
  // are stripped (not rejected) so existing clients keep working.
  express.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_OPTIONS));

  // Versioned API: every route is served under /api/v1/... . The
  // unversioned /api/... paths still work for existing clients but are
  // deprecated (see markUnversionedDeprecated).
  express.use(markUnversionedDeprecated);
  express.setGlobalPrefix('api');
  express.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: [VERSION_NEUTRAL, API_VERSION],
  });
}

export const API_VERSION = '1';

/** Paths that are not API resources and stay unversioned. */
const UNVERSIONED_OK = /^\/api\/(docs|docs-json|docs-yaml)(\/|$)/;

/**
 * Unversioned /api/... requests get `Deprecation: true` and a Link to the
 * /api/v1 equivalent (RFC 8594 / draft-ietf-httpapi-deprecation-header).
 */
function markUnversionedDeprecated(req: any, res: any, next: () => void) {
  const path: string = req.path ?? '';
  if (path.startsWith('/api/') && !/^\/api\/v\d+(\/|$)/.test(path) && !UNVERSIONED_OK.test(path)) {
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', `</api/v${API_VERSION}${path.slice(4)}>; rel="successor-version"`);
  }
  next();
}
