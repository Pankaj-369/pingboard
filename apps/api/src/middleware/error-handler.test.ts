import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ErrorBody } from '../../test/types.js';
import { AppError } from '../lib/errors.js';
import { errorHandler } from './error-handler.js';
import { requestLogger } from './request-logger.js';

// A tiny app with routes that throw, so each error branch can be exercised.
function buildTestApp(): express.Express {
  const app = express();
  app.use(requestLogger);
  app.get('/app-error', () => {
    throw new AppError(409, 'CONFLICT', 'Already exists');
  });
  app.get('/zod-error', () => {
    z.object({ name: z.string() }).parse({});
  });
  app.get('/async-crash', async () => {
    await Promise.resolve();
    throw new Error('secret internal detail');
  });
  app.use(errorHandler);
  return app;
}

const app = buildTestApp();

describe('errorHandler', () => {
  it('uses the status and code of an AppError', async () => {
    const res = await request(app).get('/app-error');

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: 'CONFLICT', message: 'Already exists' } });
  });

  it('turns a ZodError into a 400 with the issues', async () => {
    const res = await request(app).get('/zod-error');

    const body = res.body as ErrorBody;
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.issues?.[0]?.path).toEqual(['name']);
  });

  it('hides details of unexpected errors thrown from async handlers', async () => {
    const res = await request(app).get('/async-crash');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
    });
    expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
  });
});
