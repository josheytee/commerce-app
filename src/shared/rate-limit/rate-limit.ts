import { ExecutionContext, SetMetadata } from '@nestjs/common';
import { SkipThrottle, ThrottlerModuleOptions } from '@nestjs/throttler';
import type { RequestClient } from '../logging/request-context';

const SENSITIVE = 'rate-limit:sensitive';
const MINUTE = 60_000;

/**
 * Stricter per-IP limit for routes attackers hammer: sign-in, sign-up,
 * token refresh, payment verification (SENSITIVE_RATE_LIMIT_PER_MINUTE).
 */
export const SensitiveRateLimit = () => SetMetadata(SENSITIVE, true);

/** For third-party callbacks (webhooks) that must never be throttled. */
export const NoRateLimit = () => SkipThrottle({ default: true, sensitive: true });

const envLimit = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const requestOf = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest();
// Not req.client: Node's IncomingMessage.client is an alias of the socket.
const clientOf = (req: any): RequestClient | undefined => req.apiClient;
const ipOf = (req: any): string => req.ip ?? req.socket?.remoteAddress ?? 'unknown';

/**
 * Two limits, read at request time so they can change without a deploy
 * of code (env, or the client's own rate_limit_per_minute):
 *
 * - default: per API client. A secret key (server) is counted per key; a
 *   publishable key is public and shared by every visitor of a storefront,
 *   so it is counted per key and visitor IP. Without a key: per IP.
 *   API_CLIENT_RATE_LIMIT_PER_MINUTE (default 600) / RATE_LIMIT_PER_MINUTE
 *   (no key, default 300).
 * - sensitive: per IP, only on @SensitiveRateLimit() routes (default 10).
 *
 * Counters are kept in memory per process: with several instances, each
 * enforces its own limit.
 */
export function rateLimitOptions(): ThrottlerModuleOptions {
  return {
    errorMessage: 'Too many requests; slow down and retry after the Retry-After delay',
    throttlers: [
      {
        name: 'default',
        ttl: MINUTE,
        limit: (ctx) => {
          const client = clientOf(requestOf(ctx));
          if (!client) return envLimit('RATE_LIMIT_PER_MINUTE', 300);
          return client.rateLimitPerMinute ?? envLimit('API_CLIENT_RATE_LIMIT_PER_MINUTE', 600);
        },
        getTracker: (req) => {
          const client = clientOf(req);
          if (!client) return `ip:${ipOf(req)}`;
          return client.kind === 'secret' ? `client:${client.id}` : `client:${client.id}:ip:${ipOf(req)}`;
        },
      },
      {
        name: 'sensitive',
        ttl: MINUTE,
        limit: () => envLimit('SENSITIVE_RATE_LIMIT_PER_MINUTE', 10),
        getTracker: (req) => `ip:${ipOf(req)}`,
        skipIf: (ctx) => !Reflect.getMetadata(SENSITIVE, ctx.getHandler()),
      },
    ],
  };
}
