import { z } from 'zod';

// Same limits as the DB check constraints in db/schema.ts. The API checks them first so
// users get a clear 400 instead of a database error.
export const MONITOR_LIMITS = {
  intervalSeconds: { min: 30, max: 3600 },
  timeoutMs: { min: 1000, max: 30_000 },
  failureThreshold: { min: 1, max: 20 },
  urlMaxLength: 2048,
} as const;

/** Every field a user can set on a monitor. orgId and status are never taken from input. */
const monitorFields = z.object({
  name: z.string().trim().min(1).max(100),
  url: z
    .url({ protocol: /^https?$/, error: 'Must be a valid http:// or https:// URL' })
    .trim()
    .max(MONITOR_LIMITS.urlMaxLength),
  method: z.enum(['GET', 'HEAD']),
  intervalSeconds: z
    .number()
    .int()
    .min(MONITOR_LIMITS.intervalSeconds.min)
    .max(MONITOR_LIMITS.intervalSeconds.max),
  timeoutMs: z.number().int().min(MONITOR_LIMITS.timeoutMs.min).max(MONITOR_LIMITS.timeoutMs.max),
  // null = any 2xx or 3xx response counts as up.
  expectedStatus: z.number().int().min(100).max(599).nullable(),
  failureThreshold: z
    .number()
    .int()
    .min(MONITOR_LIMITS.failureThreshold.min)
    .max(MONITOR_LIMITS.failureThreshold.max),
  isPublic: z.boolean(),
});

export type MonitorSettings = z.infer<typeof monitorFields>;

/**
 * A check must finish (or time out) before the next one is due, otherwise checks of
 * the same monitor could pile up. Applied to the full settings, so updates that change
 * only one of the two fields are checked against the stored value of the other.
 */
const timeoutBelowInterval = (settings: Pick<MonitorSettings, 'intervalSeconds' | 'timeoutMs'>) =>
  settings.timeoutMs < settings.intervalSeconds * 1000;

const timeoutBelowIntervalRule = {
  message: 'timeoutMs must be less than intervalSeconds × 1000',
  path: ['timeoutMs'],
};

/** Complete, valid monitor settings. Used for creating and for re-checking an update. */
export const monitorSettingsSchema = monitorFields.refine(
  timeoutBelowInterval,
  timeoutBelowIntervalRule,
);

export const createMonitorSchema = monitorFields
  .extend({
    method: monitorFields.shape.method.default('GET'),
    intervalSeconds: monitorFields.shape.intervalSeconds.default(60),
    timeoutMs: monitorFields.shape.timeoutMs.default(10_000),
    expectedStatus: monitorFields.shape.expectedStatus.default(null),
    failureThreshold: monitorFields.shape.failureThreshold.default(3),
    isPublic: monitorFields.shape.isPublic.default(false),
  })
  .refine(timeoutBelowInterval, timeoutBelowIntervalRule);

/** Any subset of the fields. The service merges it with the stored monitor and re-validates. */
export const updateMonitorSchema = monitorFields
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Provide at least one field' });

export type CreateMonitorInput = z.infer<typeof createMonitorSchema>;
export type UpdateMonitorInput = z.infer<typeof updateMonitorSchema>;

export const monitorParamsSchema = z.object({ monitorId: z.uuid() });
