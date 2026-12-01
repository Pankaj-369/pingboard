import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Keeps credentials out of the logs even if request/response headers, or an object that
 * holds a secret (e.g. an alert channel's config), get logged by mistake.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'secret',
  '*.secret',
  '*.*.secret',
];

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: REDACT_PATHS,
  // JSON in production (for log tools); readable, coloured output while developing.
  ...(env.NODE_ENV === 'development' && {
    transport: { target: 'pino-pretty', options: { colorize: true } },
  }),
});
