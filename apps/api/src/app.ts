import express from 'express';
import type { Redis } from 'ioredis';
import type { Database } from './db/client.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestLogger } from './middleware/request-logger.js';
import { healthRouter } from './modules/health/routes.js';

/** Connections the app needs. Passed in, so tests can supply their own. */
export interface AppDeps {
  db: Database;
  redis: Redis;
}

/**
 * Builds the Express app without starting a server, so tests can pass it
 * straight to supertest and server.ts decides how to listen.
 */
export function buildApp(deps: AppDeps): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestLogger);
  app.use(express.json({ limit: '100kb' }));

  app.use(healthRouter(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
