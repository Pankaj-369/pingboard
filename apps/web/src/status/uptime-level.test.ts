import { describe, expect, it } from 'vitest';
import { describeDay, uptimeLevel } from './uptime-level';

describe('uptimeLevel', () => {
  it('maps uptime to a level, and missing data to "none" (never to good)', () => {
    expect(uptimeLevel(100)).toBe('good');
    expect(uptimeLevel(99.5)).toBe('good');
    expect(uptimeLevel(99.49)).toBe('degraded');
    expect(uptimeLevel(95)).toBe('degraded');
    expect(uptimeLevel(94.99)).toBe('outage');
    expect(uptimeLevel(0)).toBe('outage');
    expect(uptimeLevel(null)).toBe('none');
  });
});

describe('describeDay', () => {
  it('names the UTC day and its uptime, or says there is no data', () => {
    expect(describeDay('2026-11-30', 99.3125)).toBe('30 Nov 2026: 99.31% uptime');
    expect(describeDay('2026-11-30', 100)).toBe('30 Nov 2026: 100% uptime');
    expect(describeDay('2026-11-29', null)).toBe('29 Nov 2026: no data');
  });
});
