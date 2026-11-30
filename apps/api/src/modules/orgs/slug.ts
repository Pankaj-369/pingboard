import { randomBytes } from 'node:crypto';

/** Slug length limits, for slugs a user picks and ones made from a name. */
export const SLUG_LENGTH = { min: 3, max: 40 } as const;

/** Same pattern as the DB check `organizations_slug_format`: words of a–z/0–9 joined by single dashes. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "-3f9a": what withRandomSuffix adds. */
const SUFFIX_LENGTH = 5;

/**
 * Words that can't be a status page address: they look official ("admin", "status"), or
 * collide with app routes and paths we might use later (`/login`, `/api`, `www.`).
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'about',
  'account',
  'admin',
  'alerts',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'blog',
  'dashboard',
  'docs',
  'help',
  'login',
  'logout',
  'mail',
  'monitors',
  'org',
  'pingboard',
  'public',
  'register',
  'root',
  'settings',
  'signin',
  'signup',
  'static',
  'status',
  'support',
  'system',
  'www',
]);

/** True if a slug meets every rule (pattern, length, not reserved). Uniqueness is the DB's job. */
export function isValidSlug(slug: string): boolean {
  return (
    SLUG_PATTERN.test(slug) &&
    slug.length >= SLUG_LENGTH.min &&
    slug.length <= SLUG_LENGTH.max &&
    !RESERVED_SLUGS.has(slug)
  );
}

/**
 * Turns an organisation name into a URL-safe slug: "Café Plus Ltd." -> "cafe-plus-ltd".
 * Always matches the DB check; falls back to "org" if the name has no usable characters
 * (e.g. only emoji). Cut short enough that a random suffix still fits in the maximum.
 * The result may still be too short or reserved; createOrganization adds a suffix then.
 */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD') // split "é" into "e" + accent mark...
    .replace(/[̀-ͯ]/g, '') // ...and drop the accent marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // any run of other characters becomes one dash
    .slice(0, SLUG_LENGTH.max - SUFFIX_LENGTH)
    .replace(/^-+|-+$/g, ''); // no leading/trailing dashes (also after slicing)
  return slug || 'org';
}

/** "acme" -> "acme-3f9a": used when the plain slug is taken, reserved or too short. */
export function withRandomSuffix(slug: string): string {
  return `${slug}-${randomBytes(2).toString('hex')}`;
}
