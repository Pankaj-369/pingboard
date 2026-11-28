import { randomBytes } from 'node:crypto';

/** Leaves room for a "-xxxx" suffix while staying a readable URL segment. */
const MAX_SLUG_LENGTH = 40;

/**
 * Turns an organisation name into a URL-safe slug: "Café Plus Ltd." -> "cafe-plus-ltd".
 * Always matches the DB check `^[a-z0-9]+(-[a-z0-9]+)*$`; falls back to "org" if the
 * name has no usable characters (e.g. only emoji).
 */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD') // split "é" into "e" + accent mark...
    .replace(/[̀-ͯ]/g, '') // ...and drop the accent marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // any run of other characters becomes one dash
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, ''); // no leading/trailing dashes (also after slicing)
  return slug || 'org';
}

/** "acme" -> "acme-3f9a": used when the plain slug is already taken. */
export function withRandomSuffix(slug: string): string {
  return `${slug}-${randomBytes(2).toString('hex')}`;
}
