import { z } from 'zod';
import { DEV_ALERT_SECRET_KEY, parsePreviousKeys, parseSecretKey } from '../lib/secret-box.js';

/** Runs a parser that throws, as a zod check, so its message becomes the env error. */
const validWith =
  (parse: (value: string) => unknown) => (value: string | undefined, ctx: z.RefinementCtx) => {
    if (value === undefined) return;
    try {
      parse(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  };

/** An optional setting where a blank line in .env (`SMTP_HOST=`) means "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    // No defaults: connecting to the wrong database by accident is worse than not starting.
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    // Signs access tokens (HS256). Anyone with this value can forge a login, so it must
    // be long and random: 32+ characters, e.g. 48 random bytes in base64url.
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    // Lets monitors target private/loopback addresses (e.g. a service on localhost).
    // Development only: in production it would let users probe our internal network.
    ALLOW_PRIVATE_TARGETS: z.stringbool().default(false),
    // Email alerts. Without SMTP_HOST, emails are written to the log instead of sent.
    SMTP_HOST: optionalText,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    // true = TLS from the first byte (usually port 465); false = STARTTLS upgrade (587).
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: optionalText,
    SMTP_PASS: optionalText,
    SMTP_FROM: z.string().min(3).default('Pingboard <alerts@pingboard.local>'),
    // Encrypts webhook signing secrets in the database (AES-256-GCM): 32 random bytes in
    // base64. Required in production; development and tests fall back to a fake key.
    ALERT_SECRET_KEY: optionalText.superRefine(validWith(parseSecretKey)),
    // Stored with every ciphertext. Raise it when you change ALERT_SECRET_KEY.
    ALERT_SECRET_KEY_VERSION: z.coerce.number().int().min(1).default(1),
    // Old keys, still needed to read values they encrypted: "1:<base64>,2:<base64>".
    ALERT_SECRET_PREVIOUS_KEYS: optionalText.superRefine(validWith(parsePreviousKeys)),
    // How many proxies sit in front of the API (Express "trust proxy"). 0 = none: the
    // client IP is the socket address and X-Forwarded-For is ignored, so nobody can fake
    // their IP to dodge rate limits. 1 behind Caddy, so the real client IP is used.
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    // Bearer token for GET /metrics (API) and the worker's metrics port. Required in
    // production; without it (development) the metrics endpoints answer 404.
    METRICS_TOKEN: optionalText.pipe(
      z.string().min(24, 'must be at least 24 characters').optional(),
    ),
    // Port of the worker's own /metrics endpoint (only started when METRICS_TOKEN is set).
    WORKER_METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
    // When set, POST /api/auth/register needs this code in `inviteCode`. Unset = anyone
    // who finds the site can sign up (the server warns about that in production).
    REGISTRATION_INVITE_CODE: optionalText.pipe(
      z.string().min(12, 'must be at least 12 characters').optional(),
    ),
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.ALLOW_PRIVATE_TARGETS), {
    message: 'must not be true in production',
    path: ['ALLOW_PRIVATE_TARGETS'],
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      (env.ALERT_SECRET_KEY !== undefined && env.ALERT_SECRET_KEY !== DEV_ALERT_SECRET_KEY),
    { message: 'must be set to a real key in production', path: ['ALERT_SECRET_KEY'] },
  )
  .refine((env) => env.NODE_ENV !== 'production' || env.METRICS_TOKEN !== undefined, {
    message: 'must be set in production',
    path: ['METRICS_TOKEN'],
  })
  .transform((env) => ({ ...env, ALERT_SECRET_KEY: env.ALERT_SECRET_KEY ?? DEV_ALERT_SECRET_KEY }));

export type Env = z.infer<typeof envSchema>;

/**
 * Validates a set of environment variables. Pure, so it can be unit-tested
 * without touching process.env.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

// Load the repo-root .env in local development. Variables already set in the real
// environment win over the file, and a missing file is fine (CI and Docker set vars
// directly). The relative path works from both src/config and dist/config.
function loadDotEnvFile(): void {
  try {
    process.loadEnvFile(new URL('../../../../.env', import.meta.url));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function loadEnv(): Env {
  loadDotEnvFile();
  try {
    return parseEnv(process.env);
  } catch (error) {
    // Fail fast: a misconfigured server should not start at all.
    console.error((error as Error).message);
    process.exit(1);
  }
}

export const env = loadEnv();
