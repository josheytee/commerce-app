import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { API_VERSION } from './app.setup';

const DESCRIPTION = `
Headless API for the Ojalanta multi-vendor marketplace. Base path: \`/api/v${API_VERSION}\`.

**Applications** identify themselves with an API client key in \`X-Client-Key\`:
- \`pk_…\` publishable key, for browsers and apps. From a browser, the page's origin must be one the client registered.
- \`sk_…\` secret key, for servers only (refused from browsers).
- A vendor's key only sees and sells that vendor's catalogue; customers who sign in through it can use their session only there.

Platform admins create keys under \`/admin/api-clients\`; verified vendors under \`/vendors/{vendorId}/api-clients\`.

**Users** sign in with \`POST /auth/login\` and send \`Authorization: Bearer <access_token>\`. Access tokens are short-lived; renew them with \`POST /auth/refresh\`.

**Errors** have the shape \`{ success: false, message, errorCode, meta: { statusCode, requestId } }\`. Quote the \`X-Request-Id\` header when reporting a problem.

**Rate limits**: \`429\` with \`Retry-After\` when exceeded; see the \`X-RateLimit-*\` headers.

The unversioned \`/api/…\` paths are deprecated and will be removed.
`.trim();

/** The API contract: only the current version's paths. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Ojalanta API')
    .setDescription(DESCRIPTION)
    .setVersion(API_VERSION)
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-Client-Key' }, 'client-key')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'Access token from /auth/login' })
    .addSecurityRequirements('client-key')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  const prefix = `/api/v${API_VERSION}/`;
  document.paths = Object.fromEntries(
    Object.entries(document.paths).filter(([path]) => path.startsWith(prefix)),
  );
  return document;
}

/** Swagger UI at /api/docs, the JSON contract at /api/docs-json. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app), {
    swaggerOptions: { persistAuthorization: true },
  });
}
