import { describe, expect, it } from 'vitest';
import { isValidSlug, SLUG_LENGTH, slugify, withRandomSuffix } from './slug.js';

const SLUG_FORMAT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

describe('slugify', () => {
  it.each([
    ['Acme', 'acme'],
    ['Acme Corp', 'acme-corp'],
    ['  Café Plus Ltd.  ', 'cafe-plus-ltd'],
    ['Rock & Roll!!', 'rock-roll'],
    ['Team_42 / Ops', 'team-42-ops'],
    ['🚀🚀', 'org'],
    ['---', 'org'],
  ])('%j -> %j', (name, expected) => {
    expect(slugify(name)).toBe(expected);
  });

  it('caps the length without leaving a trailing dash', () => {
    const slug = slugify(`${'a'.repeat(39)} bbbb`);

    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug).toMatch(SLUG_FORMAT);
  });
});

describe('withRandomSuffix', () => {
  it('adds a 4-character hex suffix that keeps the slug valid', () => {
    expect(withRandomSuffix('acme')).toMatch(/^acme-[0-9a-f]{4}$/);
  });
});

describe('isValidSlug', () => {
  it('accepts lowercase words joined by single hyphens, 3 to 40 characters', () => {
    expect(isValidSlug('acme')).toBe(true);
    expect(isValidSlug('acme-status-2')).toBe(true);
    expect(isValidSlug('a'.repeat(40))).toBe(true);
  });

  it('rejects bad patterns, lengths and reserved words', () => {
    for (const slug of ['ab', 'a'.repeat(41), 'Acme', '-acme', 'ac--me', 'api', 'status']) {
      expect(isValidSlug(slug)).toBe(false);
    }
  });
});

describe('slugify and the suffix', () => {
  it('leaves room for a suffix within the maximum length', () => {
    const slug = slugify('a very long organisation name that goes on and on and on');

    expect(`${slug}-abcd`.length).toBeLessThanOrEqual(SLUG_LENGTH.max);
  });
});
