import { createLogger, format, transports } from 'winston';
import { currentRequestId } from '../shared/logging/request-context';

/**
 * Logs go to stdout only (the platform collects them; files in a
 * container are lost). JSON in production, readable text otherwise:
 * LOG_FORMAT=json|pretty and LOG_LEVEL override.
 */
/** Adds the id of the request being handled, if any. */
const withRequestId = format((info) => {
  if (!info.requestId) {
    const id = currentRequestId();
    if (id) info.requestId = id;
  }
  return info;
});

const pretty = format.printf(
  ({ timestamp, level, message, context, requestId, stack }) => {
    const text =
      typeof message === 'string' ? message : JSON.stringify(message);
    return `${timestamp} ${level.toUpperCase().padEnd(5)} ${context ? `[${context}] ` : ''}${text}${requestId ? ` (req ${requestId})` : ''}${stack ? `\n${stack}` : ''}`;
  },
);

export function createAppLogger() {
  const production = process.env.NODE_ENV === 'production';
  const json =
    (process.env.LOG_FORMAT ?? (production ? 'json' : 'pretty')) === 'json';
  return createLogger({
    level: process.env.LOG_LEVEL ?? (production ? 'info' : 'debug'),
    format: format.combine(
      format.timestamp(),
      format.errors({ stack: true }),
      withRequestId(),
      json ? format.json() : pretty,
    ),
    transports: [new transports.Console()],
  });
}
