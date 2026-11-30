import { describe, expect, it } from 'vitest';
import { dayTicks } from './ResponseTimeChart';

describe('dayTicks', () => {
  const start = new Date(2026, 10, 23, 22, 15).getTime(); // 23 Nov, 22:15 local
  const end = new Date(2026, 10, 30, 22, 15).getTime();

  it('puts one tick on each local midnight for 7 days', () => {
    const ticks = dayTicks(start, end, '7d')!;

    expect(ticks).toHaveLength(7);
    expect(new Date(ticks[0]!)).toEqual(new Date(2026, 10, 24));
    expect(ticks.every((t) => new Date(t).getHours() === 0)).toBe(true);
  });

  it('spaces ticks 5 days apart for 30 days, and leaves 24 h to Recharts', () => {
    const monthStart = new Date(2026, 9, 31, 22, 0).getTime();

    expect(dayTicks(monthStart, end, '30d')!.map((t) => new Date(t).getDate())).toEqual([
      1, 6, 11, 16, 21, 26,
    ]);
    expect(dayTicks(start, end, '24h')).toBeUndefined();
  });
});
