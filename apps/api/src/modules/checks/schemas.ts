import { z } from 'zod';

/**
 * The chart ranges and how finely each is cut into buckets. About 100 points per chart:
 * enough detail to spot a slow hour, few enough to draw and send quickly.
 * Both values go to Postgres as `interval` strings.
 */
export const STATS_RANGES = {
  '24h': { length: '24 hours', bucket: '15 minutes' }, // 96 buckets
  '7d': { length: '7 days', bucket: '2 hours' }, // 84 buckets
  '30d': { length: '30 days', bucket: '6 hours' }, // 120 buckets
} as const;

export type StatsRange = keyof typeof STATS_RANGES;

/** `?range=24h|7d|30d`, default 24h. */
export const statsQuerySchema = z.object({
  range: z.enum(['24h', '7d', '30d']).default('24h'),
});

export const CHECK_LIST_LIMIT = { default: 50, max: 100 } as const;

/** `?limit=N`. Query values are strings, so it is coerced. */
export const listChecksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(CHECK_LIST_LIMIT.max).default(CHECK_LIST_LIMIT.default),
});
