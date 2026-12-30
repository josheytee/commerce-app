import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { API_VERSION } from './app.setup';
import {
  accessOf,
  collectHandlers,
  describeAccess,
} from './developer-portal/api-access';
import { RECORDED_EXAMPLES } from './developer-portal/recorded-examples';
import {
  displayTag,
  tagGroups,
  UNTAGGED_BY_PATH,
} from './developer-portal/sections';

const DESCRIPTION = `
Headless API for the Ojalanta multi-vendor marketplace. Base path: \`/api/v${API_VERSION}\`.
Guides, a live playground and code samples: [Developer Portal](/developers).

**Applications** identify themselves with an API client key in \`X-Client-Key\`:
- \`pk_…\` publishable key, for browsers and apps. From a browser, the page's origin must be one the client registered.
- \`sk_…\` secret key, for servers only (refused from browsers).
- A vendor's key only sees and sells that vendor's catalogue; users who sign in through it can use their session only with that key.

Platform admins create keys for the platform; verified vendors under \`/vendors/{vendorId}/api-clients\`.

**Users** sign in with \`POST /auth/login\` and send \`Authorization: Bearer <access_token>\`. Access tokens are short-lived; renew them with \`POST /auth/refresh\`.
Each operation says who may call it.

**Errors** have the shape \`{ success: false, message, errorCode, meta: { statusCode, requestId } }\`. Quote the \`X-Request-Id\` header when reporting a problem.

**Rate limits**: \`429\` with \`Retry-After\` when exceeded.

The unversioned \`/api/…\` paths are deprecated and will be removed.
`.trim();

const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const;

const ERROR_SCHEMA = {
  type: 'object',
  required: ['success', 'message', 'errorCode', 'meta'],
  properties: {
    success: { type: 'boolean', enum: [false] },
    message: { type: 'string' },
    errorCode: { type: 'string', description: 'Stable, machine-readable code' },
    errors: {
      type: 'array',
      description: 'Each validation problem (field is set when known)',
      items: {
        type: 'object',
        properties: { message: { type: 'string' }, field: { type: 'string' } },
      },
    },
    meta: {
      type: 'object',
      properties: {
        statusCode: { type: 'integer' },
        timestamp: { type: 'string', format: 'date-time' },
        path: { type: 'string' },
        method: { type: 'string' },
        requestId: {
          type: 'string',
          nullable: true,
          description: 'Also in the X-Request-Id header',
        },
        responseTime: { type: 'string' },
      },
    },
  },
};

const errorExample = (
  statusCode: number,
  errorCode: string,
  message: string,
  errors?: Array<{ message: string }>,
) => ({
  success: false,
  message,
  errorCode,
  ...(errors && { errors }),
  meta: {
    statusCode,
    timestamp: '2026-12-30T12:00:00.000Z',
    path: '/api/v1/…',
    method: 'GET',
    requestId: '0b6f3c1e-2d4a-4e8b-9c7d-5a1f2e3b4c5d',
  },
});

const errorResponse = (
  description: string,
  examples: Record<string, ReturnType<typeof errorExample>>,
) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ErrorResponse' },
      examples: Object.fromEntries(
        Object.entries(examples).map(([k, value]) => [k, { value }]),
      ),
    },
  },
});

/** Errors every API returns in the same shape (examples are the server's real codes and messages). */
const STANDARD_ERRORS = {
  BadRequest: errorResponse(
    'The request is invalid: see `errors` for each field.',
    {
      validation: errorExample(
        400,
        'HTTP_400',
        'name must be longer than or equal to 2 characters',
        [{ message: 'name must be longer than or equal to 2 characters' }],
      ),
    },
  ),
  Unauthorized: errorResponse('Missing or invalid credentials.', {
    signIn: errorExample(401, 'HTTP_401', 'Unauthorized'),
    clientKey: errorExample(
      401,
      'INVALID_CLIENT_KEY',
      'Unknown or revoked API client key',
    ),
    noClientKey: errorExample(
      401,
      'CLIENT_KEY_REQUIRED',
      'Send your API client key in the X-Client-Key header',
    ),
  }),
  Forbidden: errorResponse('Signed in, but not allowed to do this.', {
    permissions: errorExample(
      403,
      'HTTP_403',
      'You do not have the required permissions',
    ),
    secretInBrowser: errorExample(
      403,
      'SECRET_KEY_IN_BROWSER',
      'Secret keys are for servers only; use the publishable key in browsers',
    ),
    origin: errorExample(
      403,
      'ORIGIN_NOT_ALLOWED',
      'This key is not allowed from https://example.com',
    ),
  }),
  NotFound: errorResponse('Not found, or not visible to this caller.', {
    notFound: errorExample(404, 'HTTP_404', 'Vendor not found'),
  }),
  RateLimited: errorResponse(
    'Too many requests: wait for `Retry-After` seconds.',
    {
      rateLimited: errorExample(
        429,
        'HTTP_429',
        'Too many requests; slow down and retry after the Retry-After delay',
      ),
    },
  ),
};

export interface OpenApiOptions {
  /** public (default): what anyone may read; staff-only operations are left out. internal: everything. */
  audience?: 'public' | 'internal';
}

/** The API contract: only the current version's paths. */
export function buildOpenApiDocument(
  app: INestApplication,
  { audience = 'public' }: OpenApiOptions = {},
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Ojalanta API')
    .setDescription(DESCRIPTION)
    .setVersion(API_VERSION)
    .addServer('/', 'This server')
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'X-Client-Key',
        description: 'Publishable (pk_…) or secret (sk_…) API client key',
      },
      'client-key',
    )
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      description: 'Access token from POST /auth/login',
    })
    .addSecurityRequirements('client-key')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  const handlers = collectHandlers(app);
  const prefix = `/api/v${API_VERSION}/`;
  const paths: OpenAPIObject['paths'] = {};
  const tagsUsed = new Set<string>();

  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith(prefix)) continue;
    const kept: any = {};
    for (const [key, value] of Object.entries(item)) {
      if (!(METHODS as readonly string[]).includes(key)) {
        kept[key] = value;
        continue;
      }
      const op: any = value;
      const access = accessOf(handlers.get(op.operationId), key, path);
      if (audience === 'public' && access.audience === 'staff') continue;

      const tags: string[] = (
        op.tags?.length
          ? op.tags
          : [UNTAGGED_BY_PATH.find(([re]) => re.test(path))?.[1] ?? 'More']
      ).map(displayTag);
      op.tags = tags;
      tags.forEach((t) => tagsUsed.add(t));

      op.security = access.bearer
        ? [{ 'client-key': [], bearer: [] }]
        : [{ 'client-key': [] }];
      op['x-ojalanta-access'] = access;
      const rule = `**Access:** ${describeAccess(access)}`;
      op.description = op.description ? `${op.description}\n\n${rule}` : rule;

      addErrors(op, key, path, access.bearer, access.audience);
      const recorded = RECORDED_EXAMPLES[op.operationId];
      if (recorded) attachRecorded(op, recorded);
      kept[key] = op;
    }
    if (METHODS.some((m) => kept[m])) paths[path] = kept;
  }
  document.paths = paths;

  const tags = [...tagsUsed].sort();
  document.tags = tags.map((name) => ({ name }));
  (document as any)['x-tagGroups'] = tagGroups(tags);
  document.components = {
    ...document.components,
    schemas: {
      ...document.components?.schemas,
      ErrorResponse: ERROR_SCHEMA as any,
    },
    responses: {
      ...document.components?.responses,
      ...(STANDARD_ERRORS as any),
    },
  };
  return document;
}

/** The error responses an operation can return, unless it documents its own. */
function addErrors(
  op: any,
  method: string,
  path: string,
  bearer: boolean,
  audience: string,
) {
  const responses = (op.responses ??= {});
  const add = (code: string, ref: string) => {
    if (!responses[code])
      responses[code] = { $ref: `#/components/responses/${ref}` };
  };
  if (['post', 'put', 'patch'].includes(method) && op.requestBody)
    add('400', 'BadRequest');
  // Every call can fail on an unknown client key; signed-in calls also on the token
  add('401', 'Unauthorized');
  if (bearer && audience !== 'user') add('403', 'Forbidden');
  if (path.includes('{')) add('404', 'NotFound');
  add('429', 'RateLimited');
}

/** A response recorded from a real call, shown next to the schema. */
function attachRecorded(
  op: any,
  recorded: { status: string; summary: string; value: unknown },
) {
  const res = (op.responses[recorded.status] ??= {
    description: recorded.summary,
  });
  const content = (res.content ??= {});
  const json = (content['application/json'] ??= {});
  json.examples = {
    ...json.examples,
    recorded: { summary: recorded.summary, value: recorded.value },
  };
}

/** Swagger UI at /api/docs, the JSON contract at /api/docs-json (public operations only). */
export function setupOpenApi(
  app: INestApplication,
  document = buildOpenApiDocument(app),
): void {
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: { persistAuthorization: false },
  });
}
