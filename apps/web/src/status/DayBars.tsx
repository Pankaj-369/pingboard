import { useState, type KeyboardEvent } from 'react';
import { describeDay, uptimeLevel, type UptimeLevel } from './uptime-level';

// Full height for days with data; a short grey stub for "no data", so it differs in shape
// as well as colour.
const LEVEL_CLASS: Record<UptimeLevel, string> = {
  good: 'h-full bg-emerald-500',
  degraded: 'h-full bg-amber-400',
  outage: 'h-full bg-red-500',
  none: 'h-1/3 bg-zinc-300',
};

interface DayBarsProps {
  monitorName: string;
  days: { date: string; uptime: number | null }[];
}

/**
 * One bar per day, oldest on the left. A tooltip names the day under the pointer (or the
 * tapped one on a phone). Keyboard users get one tab stop, move between days with the arrow
 * keys, Home and End, and a screen reader hears each day as it is selected.
 */
export function DayBars({ monitorName, days }: DayBarsProps) {
  const [active, setActive] = useState<number | null>(null);
  const shown = active === null ? undefined : days[active];
  const last = days.length - 1;

  const onKeyDown = (event: KeyboardEvent) => {
    const current = active ?? last;
    const next =
      event.key === 'ArrowLeft'
        ? Math.max(0, current - 1)
        : event.key === 'ArrowRight'
          ? Math.min(last, current + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  };

  return (
    <div className="relative">
      <div
        role="group"
        tabIndex={0}
        aria-label={`${monitorName}: daily uptime for the last ${days.length} days. Use the arrow keys to go through the days.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((current) => current ?? last)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        className="flex h-8 items-end gap-px rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-500"
      >
        {days.map((day, index) => (
          <span
            key={day.date}
            aria-hidden="true"
            onPointerEnter={() => setActive(index)}
            onClick={() => setActive(index)}
            className={`min-w-0 flex-1 rounded-[1px] ${LEVEL_CLASS[uptimeLevel(day.uptime)]} ${
              active === index ? 'ring-2 ring-zinc-900 ring-offset-1' : ''
            }`}
          />
        ))}
      </div>

      {shown && active !== null && (
        <div
          role="tooltip"
          style={{ left: `${((active + 0.5) / days.length) * 100}%` }}
          className={`pointer-events-none absolute bottom-full mb-2 rounded-md bg-zinc-900 px-2 py-1 text-xs whitespace-nowrap text-white shadow ${
            // Keep the tooltip on screen near the ends.
            active < days.length * 0.15
              ? ''
              : active > days.length * 0.85
                ? '-translate-x-full'
                : '-translate-x-1/2'
          }`}
        >
          {describeDay(shown.date, shown.uptime)}
        </div>
      )}
      {/* Read out by screen readers as the selected day changes. */}
      <p aria-live="polite" className="sr-only">
        {shown ? describeDay(shown.date, shown.uptime) : ''}
      </p>

      <div className="mt-1 flex justify-between text-xs text-zinc-500">
        <span>{days.length} days ago</span>
        <span>Today</span>
      </div>
    </div>
  );
}
