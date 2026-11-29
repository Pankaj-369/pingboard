import { z } from 'zod';

export const INCIDENT_LIST_LIMIT = { default: 50, max: 100 } as const;

/** `?status=open|resolved&limit=N`. Query values are strings, so limit is coerced. */
export const listIncidentsQuerySchema = z.object({
  status: z.enum(['open', 'resolved']).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INCIDENT_LIST_LIMIT.max)
    .default(INCIDENT_LIST_LIMIT.default),
});

export type ListIncidentsQuery = z.infer<typeof listIncidentsQuerySchema>;
