import { loggablePath } from '../loggable-path';
import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { runWithRequestContext } from '../logging/request-context';

/** An id from a proxy or client is kept if it is short and plain. */
const SAFE_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Gives every request an id (X-Request-Id: kept from the caller if
 * valid, else new), returns it in the response header and error
 * bodies, tags every log line written while handling the request with
 * it, and writes one access log line when the response is sent.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: Request & { requestId?: string; user?: any }, res: Response, next: NextFunction) {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      // No query string, and secret path segments (download tokens) redacted.
      const path = loggablePath(req.originalUrl ?? req.url);
      const line = {
        message: `${req.method} ${path} ${res.statusCode} ${durationMs.toFixed(0)}ms`,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Math.round(durationMs),
        userId: req.user?.id,
        clientId: (req as any).apiClient?.id,
        requestId,
      };
      // Failures themselves are logged, with stack, by AllExceptionsFilter.
      runWithRequestContext({ requestId }, () =>
        res.statusCode >= 500 ? this.logger.warn(line) : this.logger.log(line),
      );
    });

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.toLowerCase().slice(0, 300) : undefined;
    runWithRequestContext({ requestId, origin }, () => next());
  }
}
