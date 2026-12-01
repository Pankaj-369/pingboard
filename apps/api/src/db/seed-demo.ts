// Entry point for `npm run db:seed:demo` (in the production image:
// `node dist/db/seed-demo.js`). The work happens in demo-seed.ts.
import { z } from 'zod';
import { env } from '../config/env.js';
import { createRedis } from '../lib/redis.js';
import { createChecksQueue } from '../worker/queues.js';
import { createMonitorScheduler } from '../worker/scheduler.js';
import { createDatabase } from './client.js';
import {
  assertDemoSeedAllowed,
  DEFAULT_DEMO_EMAIL,
  generateDemoPassword,
  seedDemo,
} from './demo-seed.js';

// Only this script reads these, so they live here instead of the API's env schema.
const seedEnv = z
  .object({
    DEMO_MEMBER_EMAIL: z.string().trim().toLowerCase().pipe(z.email()).default(DEFAULT_DEMO_EMAIL),
    DEMO_MEMBER_PASSWORD: z
      .string()
      .optional()
      .transform((value) => value || undefined)
      .pipe(
        z
          .string()
          .min(12, 'must be at least 12 characters')
          .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'must be at most 72 bytes')
          .optional(),
      ),
    ALLOW_DEMO_SEED: z.stringbool().default(false),
  })
  .parse(process.env);

try {
  assertDemoSeedAllowed(env.NODE_ENV, seedEnv.ALLOW_DEMO_SEED);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const password = seedEnv.DEMO_MEMBER_PASSWORD ?? generateDemoPassword();
const { db, pool } = createDatabase(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL, { maxRetriesPerRequest: null });
const checksQueue = createChecksQueue(redis);

try {
  const result = await seedDemo(db, createMonitorScheduler(checksQueue), {
    email: seedEnv.DEMO_MEMBER_EMAIL,
    password,
  });
  console.log(
    [
      `Demo data ready: ${result.monitorIds.length} monitors, ${result.checks} checks, ${result.incidents} incidents.`,
      `Status page: /status/${result.slug}`,
      `Read-only login: ${seedEnv.DEMO_MEMBER_EMAIL}`,
      // Printed only when we made it up; a password you set yourself is never echoed.
      seedEnv.DEMO_MEMBER_PASSWORD
        ? 'Password: the DEMO_MEMBER_PASSWORD you set'
        : `Password (shown once, save it now): ${password}`,
    ].join('\n'),
  );
} catch (error) {
  console.error(`Demo seed failed: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await checksQueue.close();
  await redis.quit();
  await pool.end();
}
