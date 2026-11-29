import { z } from 'zod';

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
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.ALLOW_PRIVATE_TARGETS), {
    message: 'must not be true in production',
    path: ['ALLOW_PRIVATE_TARGETS'],
  });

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
