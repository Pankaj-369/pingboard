// Redis cache for public status page responses, keyed by slug.
//
// The whole HTTP answer is cached, status code included: a 200 for 30 s, and a 404 for
// 10 s, so a burst of requests for a slug that doesn't exist hits the database once, not
// every time. The cache is a speed-up only: if Redis fails, the page is built from the
// database as if there were no cache.
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/client.js';
import { organizations } from '../../db/schema.js';
import { logger } from '../../lib/logger.js';

export interface CachedResponse {
  status: 200 | 404;
  body: unknown;
}

export const statusCacheKey = (slug: string) => `status-page:${slug}`;

export async function readCachedResponse(
  redis: Redis,
  slug: string,
): Promise<CachedResponse | null> {
  try {
    const stored = await redis.get(statusCacheKey(slug));
    return stored ? (JSON.parse(stored) as CachedResponse) : null;
  } catch (error) {
    logger.warn({ err: error }, 'Status page cache read failed');
    return null;
  }
}

export async function cacheResponse(
  redis: Redis,
  slug: string,
  response: CachedResponse,
  ttlSeconds: number,
): Promise<void> {
  try {
    await redis.set(statusCacheKey(slug), JSON.stringify(response), 'EX', ttlSeconds);
  } catch (error) {
    logger.warn({ err: error }, 'Status page cache write failed');
  }
}

/** Drops cached pages, e.g. when an org changes its name or slug. */
export async function invalidateStatusPages(redis: Redis, slugs: string[]): Promise<void> {
  try {
    await redis.del(...new Set(slugs.map(statusCacheKey)));
  } catch (error) {
    logger.warn({ err: error }, 'Status page cache invalidation failed');
  }
}

/**
 * Drops an org's cached page after a change visitors should see at once: a public
 * monitor renamed or deleted, or a monitor made public or private. Not after checks:
 * status changes may show up to 30 s late, which is what the cache is for.
 */
export async function invalidateOrgStatusPage(
  db: Database,
  redis: Redis,
  orgId: string,
): Promise<void> {
  const [org] = await db
    .select({ slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (org) await invalidateStatusPages(redis, [org.slug]);
}
