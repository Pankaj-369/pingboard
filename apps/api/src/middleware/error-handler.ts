import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';

/** Catches requests that matched no route. Mounted after all routers. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
};

/** express.json() raises an error with this `type` when the body is not valid JSON. */
function isBodyParseError(error: unknown): boolean {
  return (
    error instanceof Error && (error as Error & { type?: string }).type === 'entity.parse.failed'
  );
}

/**
 * The one place errors become HTTP responses. Express 5 forwards rejected promises
 * from async handlers here automatically, so handlers can simply `throw`.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }

  if (error instanceof ZodError) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request', issues: error.issues },
    });
    return;
  }

  if (isBodyParseError(error)) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON body' } });
    return;
  }

  // Unexpected: log the full error, but never send the stack trace to the client.
  req.log.error({ err: error }, 'Unhandled error');
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
};
