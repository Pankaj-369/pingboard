import { z } from 'zod';

/** Emails are compared case-insensitively, so store and look them up in lowercase. */
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

// bcrypt only uses the first 72 *bytes* of a password and silently ignores the rest,
// so reject longer ones instead of pretending they are fully used.
const newPassword = z
  .string()
  .min(8, 'must be at least 8 characters')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'must be at most 72 bytes');

export const registerSchema = z.object({
  email,
  password: newPassword,
  name: z.string().trim().min(1).max(100),
  organizationName: z.string().trim().min(1).max(100),
  // Only checked when the server has REGISTRATION_INVITE_CODE set. No length rule here:
  // a rule would hint at the real code's length.
  inviteCode: z.string().max(1024).optional(),
});

// No length rules on login: they only matter when a password is created, and
// revealing them here would not make a wrong password any less wrong.
export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(1024),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
