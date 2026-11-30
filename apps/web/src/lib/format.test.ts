import { describe, expect, it } from 'vitest';
import { formatDuration, formatResponseTime, formatTimeAgo, formatUptime } from './format';

describe('formatUptime', () => {
  it('drops trailing zeros and shows a dash without data', () => {
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime(99.5)).toBe('99.5%');
    expect(formatUptime(99.95)).toBe('99.95%');
    expect(formatUptime(0)).toBe('0%');
    expect(formatUptime(null)).toBe('—');
  });
});

describe('formatResponseTime', () => {
  it('adds the unit', () => {
    expect(formatResponseTime(123)).toBe('123 ms');
    expect(formatResponseTime(null)).toBe('—');
  });
});

describe('formatTimeAgo', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  it('picks a sensible unit', () => {
    expect(formatTimeAgo(ago(20), now)).toBe('just now');
    expect(formatTimeAgo(ago(60), now)).toBe('1 minute ago');
    expect(formatTimeAgo(ago(5 * 60), now)).toBe('5 minutes ago');
    expect(formatTimeAgo(ago(3 * 3600), now)).toBe('3 hours ago');
    expect(formatTimeAgo(ago(2 * 86400), now)).toBe('2 days ago');
    expect(formatTimeAgo(null, now)).toBe('Never');
  });
});

describe('formatDuration', () => {
  it('uses the two largest units', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(12 * 60_000)).toBe('12m');
    expect(formatDuration(3 * 3600_000 + 5 * 60_000)).toBe('3h 5m');
    expect(formatDuration(2 * 3600_000)).toBe('2h');
    expect(formatDuration(2 * 86400_000 + 4 * 3600_000)).toBe('2d 4h');
  });
});
