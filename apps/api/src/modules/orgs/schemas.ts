import { z } from 'zod';
import { RESERVED_SLUGS, SLUG_LENGTH, SLUG_PATTERN } from './slug.js';

/** The status page address an owner or admin picks: /status/<slug>. */
export const slugSchema = z
  .string()
  .trim()
  .min(SLUG_LENGTH.min)
  .max(SLUG_LENGTH.max)
  .regex(SLUG_PATTERN, {
    error: 'Use lowercase letters, digits and single hyphens (not at the start or end)',
  })
  .refine((slug) => !RESERVED_SLUGS.has(slug), { error: 'This address is reserved' });

/** Any subset of the org's settings; the route decides who may change which. */
export const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: slugSchema,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Provide at least one field' });

export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;
