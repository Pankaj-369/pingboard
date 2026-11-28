import { describe, expect, it } from 'vitest';
import { slugify, withRandomSuffix } from './slug.js';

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
