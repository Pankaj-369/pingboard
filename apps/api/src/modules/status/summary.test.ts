import { describe, expect, it } from 'vitest';
import type { DayUptime } from './daily-uptime.js';
import { overallStatus, windowUptime } from './summary.js';

describe('overallStatus', () => {
  it('is operational when nothing is down', () => {
    expect(overallStatus(['up', 'up'])).toBe('operational');
    expect(overallStatus(['up', 'pending', 'paused'])).toBe('operational');
  });

  it('is a partial outage when some watched monitors are down', () => {
    expect(overallStatus(['up', 'down'])).toBe('partial_outage');
  });

  it('is a major outage when every watched monitor is down; paused ones do not count', () => {
    expect(overallStatus(['down', 'down'])).toBe('major_outage');
    expect(overallStatus(['down', 'paused'])).toBe('major_outage');
  });

  it('is operational when everything is paused', () => {
    expect(overallStatus(['paused'])).toBe('operational');
  });
});

describe('windowUptime', () => {
  const day = (checks: number, okChecks: number): DayUptime => ({
    date: '2026-01-01',
    uptime: checks ? (100 * okChecks) / checks : null,
    checks,
    okChecks,
  });

  it('weights days by their number of checks', () => {
    // 1,000 checks at 100% and 10 checks at 0%: about 99%, not the 50% an average of days gives.
    expect(windowUptime([day(1000, 1000), day(10, 0)])).toBe(99.01);
  });

  it('leaves days without data out instead of counting them as 100%', () => {
    expect(windowUptime([day(0, 0), day(4, 3), day(0, 0)])).toBe(75);
  });

  it('is null without any checks', () => {
    expect(windowUptime([day(0, 0), day(0, 0)])).toBeNull();
  });
});
