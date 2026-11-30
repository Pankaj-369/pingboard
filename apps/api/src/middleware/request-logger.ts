import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import { logger } from '../lib/logger.js';

const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Logs every request and gives it an id. If a proxy already sent X-Request-Id we
 * reuse it so one request can be traced across services; otherwise we make one.
 * The id is echoed back in the response so a user can quote it in a bug report.
 */
export const requestLogger = pinoHttp({
  logger,
  genReqId(req, res) {
    const incoming = req.headers[REQUEST_ID_HEADER];
    const id = typeof incoming === 'string' && incoming.length > 0 ? incoming : randomUUID();
    res.setHeader(REQUEST_ID_HEADER, id);
    return id;
  },
  // The SSE route takes the access token in the URL (EventSource can't send headers);
  // keep it out of the logs like the Authorization header.
  serializers: {
    req: (req: { url: string; query?: unknown }) => ({
      ...req,
      url: redactAccessToken(req.url),
      query: undefined,
    }),
  },
  customLogLevel(_req, res, error) {
    if (error || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
});

/** Replaces the value of an `access_token` query parameter with [REDACTED]. */
export function redactAccessToken(url: string): string {
  return url.replace(/([?&]access_token=)[^&]*/g, '$1[REDACTED]');
}
