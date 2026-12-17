import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { join } from 'path';
import { GLOBAL_VALIDATION_OPTIONS } from './shared/validation';
import { corsOptions, sandboxUploads } from './shared/http-security';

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
  express.use('/uploads', sandboxUploads);
  express.useStaticAssets(join(__dirname, '..', 'uploads'), { prefix: '/uploads/' });

  // CORS: only the origins in CORS_ORIGINS (see shared/http-security.ts).
  express.enableCors(corsOptions());

  // Validate every request body/query against its DTO. Unknown properties
  // are stripped (not rejected) so existing clients keep working.
  express.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_OPTIONS));

  express.setGlobalPrefix('api');
  express.enableVersioning({ type: VersioningType.URI });
}
