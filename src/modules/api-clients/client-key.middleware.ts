import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { currentRequestContext } from 'src/shared/logging/request-context';
import { ApiClientService } from './api-client.service';
import { SECRET_PREFIX } from './api-client-keys';

export const CLIENT_KEY_HEADER = 'x-client-key';

/** Routes called by third parties that can't send a client key. */
const KEYLESS = [
  /^\/api\/(v\d+\/)?payments\/flutterwave\/webhook\/?$/,
  // The host's health check sends no client key.
  /^\/api\/(v\d+\/)?health\/?$/,
];

const requireKey = () => process.env.REQUIRE_CLIENT_KEY === 'true';

/**
 * Identifies the calling application from X-Client-Key and records it in
 * the request context (catalogue scope, rate limit, logs).
 *
 * - unknown or revoked key: 401
 * - publishable key from a browser origin it isn't registered for: 403
 * - secret key sent by a browser (Origin header): 403, it would be exposed
 * - no key: allowed while REQUIRE_CLIENT_KEY is not 'true' (transition),
 *   otherwise 401 except for third-party callbacks such as webhooks
 */
@Injectable()
export class ClientKeyMiddleware implements NestMiddleware {
  constructor(private readonly clients: ApiClientService) {}

  async use(req: Request & { apiClient?: unknown }, res: Response, next: NextFunction) {
    // CORS preflight carries no custom headers; the CORS layer answers it.
    if (req.method === 'OPTIONS') return next();
    const header = req.headers[CLIENT_KEY_HEADER];
    const key = typeof header === 'string' ? header.trim() : '';
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.toLowerCase() : undefined;

    if (!key) {
      const path = (req.originalUrl ?? req.url).split('?')[0];
      if (requireKey() && !KEYLESS.some((re) => re.test(path))) {
        return deny(res, HttpStatus.UNAUTHORIZED, 'CLIENT_KEY_REQUIRED', 'Send your API client key in the X-Client-Key header');
      }
      return next();
    }

    let client;
    try {
      client = await this.clients.resolve(key);
    } catch (error) {
      return next(error);
    }
    if (!client) {
      return deny(res, HttpStatus.UNAUTHORIZED, 'INVALID_CLIENT_KEY', 'Unknown or revoked API client key');
    }
    if (key.startsWith(SECRET_PREFIX) && origin) {
      return deny(res, HttpStatus.FORBIDDEN, 'SECRET_KEY_IN_BROWSER',
        'Secret keys are for servers only; use the publishable key in browsers');
    }
    const allowed = client.allowed_origins ?? [];
    if (origin && allowed.length && !allowed.includes(origin)) {
      return deny(res, HttpStatus.FORBIDDEN, 'ORIGIN_NOT_ALLOWED', `This key is not allowed from ${origin}`);
    }

    const requestClient = this.clients.toRequestClient(client, key);
    // Not req.client: Node's IncomingMessage.client is the socket.
    req.apiClient = requestClient;
    const ctx = currentRequestContext();
    if (ctx) ctx.client = requestClient;
    next();
  }
}

function deny(res: Response, status: number, errorCode: string, message: string) {
  res.status(status).json({
    success: false,
    message,
    errorCode,
    meta: { statusCode: status, requestId: res.getHeader('X-Request-Id') ?? null },
  });
}
