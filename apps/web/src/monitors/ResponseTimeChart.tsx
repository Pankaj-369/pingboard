import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatResponseTime } from '../lib/format';
import type { SeriesPoint, StatsRange } from '../lib/monitors-api';

// One accent line on recessive axes and grid: accent-600 (indigo), zinc-200, zinc-500 from
// the theme in index.css. Hex, because Recharts writes them into SVG attributes, where CSS
// variables aren't reliably supported.
const LINE = '#4f46e5';
const GRID = '#e4e4e7';
const AXIS_TEXT = '#71717a';

/** Axis labels: times of day for one day, dates for longer ranges. */
function tickFormatter(range: StatsRange) {
  const options: Intl.DateTimeFormatOptions =
    range === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' };
  return (time: number) => new Date(time).toLocaleString('en-GB', options);
}

interface ChartRow {
  time: number;
  avgResponseMs: number | null;
  checks: number;
  failures: number;
}

function ChartTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: ChartRow }[];
}) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return (
    <div className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs shadow-sm">
      <p className="font-medium text-zinc-900">
        {new Date(row.time).toLocaleString('en-GB', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </p>
      <p className="mt-1 text-zinc-700">
        {row.checks === 0 ? 'No checks' : `Avg ${formatResponseTime(row.avgResponseMs)}`}
      </p>
      {row.checks > 0 && (
        <p className="text-zinc-500">
          {row.checks} checks
          {row.failures > 0 && `, ${row.failures} failed`}
        </p>
      )}
    </div>
  );
}

/**
 * Mean response time per bucket (the buckets come from the API, computed in SQL). Empty
 * buckets are null, so the line breaks there instead of pretending there was data.
 */
export function ResponseTimeChart({ points, range }: { points: SeriesPoint[]; range: StatsRange }) {
  const rows: ChartRow[] = points.map((point) => ({ ...point, time: Date.parse(point.bucket) }));

  if (rows.every((row) => row.checks === 0)) {
    return (
      <p className="flex h-64 items-center justify-center text-sm text-zinc-500">
        No checks in this period yet.
      </p>
    );
  }

  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={['dataMin', 'dataMax']}
            tickFormatter={tickFormatter(range)}
            tick={{ fill: AXIS_TEXT, fontSize: 12 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={32}
          />
          <YAxis
            unit=" ms"
            width={64}
            tick={{ fill: AXIS_TEXT, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ stroke: AXIS_TEXT, strokeDasharray: 4 }} />
          <Line
            type="monotone"
            dataKey="avgResponseMs"
            stroke={LINE}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: 'white' }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
