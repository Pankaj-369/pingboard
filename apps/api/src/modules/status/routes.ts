import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { STATUS_PAGE_CACHE_SECONDS } from '../../config/constants.js';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rate-limit.js';
import { SLUG_PATTERN } from '../orgs/slug.js';
import { cacheResponse, readCachedResponse, type CachedResponse } from './cache.js';
import { getPublicStatusPage } from './service.js';

/** Anything that can't be a slug is a 404 without touching Redis or the database. */
const paramsSchema = z.object({ slug: z.string().max(100).regex(SLUG_PATTERN) });

const NOT_FOUND: CachedResponse = {
  status: 404,
  body: { error: { code: 'NOT_FOUND', message: 'Status page not found' } },
};

/**
 * Mounted at /api/public/status. No authentication: this is the page an organisation
 * shares with its users. Rate limited per IP, and every answer (found or not) is cached.
 * `X-Cache: HIT|MISS` says whether the database was used.
 */
export function statusRouter({ db, redis }: AppDeps, rateLimit: RateLimitOptions): Router {
  const router = Router();
  const limiter = createRateLimiter(redis, 'public-status', rateLimit);

  router.get('/:slug', limiter, async (req, res) => {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(NOT_FOUND.status).json(NOT_FOUND.body);
      return;
    }
    const { slug } = params.data;

    const cached = await readCachedResponse(redis, slug);
    if (cached) {
      res.set('X-Cache', 'HIT').status(cached.status).json(cached.body);
      return;
    }

    const page = await getPublicStatusPage(db, slug);
    const response: CachedResponse = page ? { status: 200, body: page } : NOT_FOUND;
    const ttl = page ? STATUS_PAGE_CACHE_SECONDS.found : STATUS_PAGE_CACHE_SECONDS.notFound;
    await cacheResponse(redis, slug, response, ttl);
    res.set('X-Cache', 'MISS').status(response.status).json(response.body);
  });

  return router;
}
