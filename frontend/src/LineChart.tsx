import { useEffect, useMemo, useRef, useState } from 'react';

/*
 * Single-series time chart in plain SVG. Follows the dataviz method: one series and one axis,
 * so no legend (the title names it). 2px line, recessive grid, crosshair + tooltip on hover,
 * and a table view. Colours are the reference palette's dark-mode steps.
 */
const C = {
  series: '#338ced',
  grid: '#303030',
  axis: '#474747',
  inkSecondary: '#9c9c9c',
  inkPrimary: '#efefef',
  surface: '#171717',
};

export interface Point {
  ts: number;
  value: number;
}

const HEIGHT = 170;
const PAD = { top: 10, right: 12, bottom: 24, left: 40 };
const MIN_SPAN_MS = 30 * 60_000;
/** Points further apart than this are drawn as a gap (the server was offline). */
const GAP_MS = 90_000;

function niceMax(v: number): number {
  if (v <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= v) return step * pow;
  return 10 * pow;
}

const timeLabel = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dateLabel = (ts: number) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });

export function LineChart({
  title,
  points,
  format = (v) => String(Math.round(v)),
  minMax = 10,
  spanMs,
  gapMs = GAP_MS,
}: {
  title: string;
  points: Point[];
  format?: (v: number) => string;
  /** The y-axis never goes below this ceiling, so small values don't look huge. */
  minMax?: number;
  /** Show exactly this much time (e.g. 7 days) instead of fitting to the data. */
  spanMs?: number;
  /** Points further apart than this are drawn as a gap. Set it for coarse (bucketed) data. */
  gapMs?: number;
}) {
  const multiDay = (spanMs ?? 0) > 36 * 3_600_000;
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showTable]);

  const geo = useMemo(() => {
    const now = Date.now();
    const end = Math.max(now, points.at(-1)?.ts ?? now);
    const start = spanMs ? end - spanMs : Math.min(end - MIN_SPAN_MS, points[0]?.ts ?? end);
    const yMax = niceMax(Math.max(minMax, ...points.map((p) => p.value)));
    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const x = (ts: number) => PAD.left + ((ts - start) / (end - start)) * plotW;
    const y = (v: number) => PAD.top + plotH - (v / yMax) * plotH;

    let d = '';
    points.forEach((p, i) => {
      const gap = i === 0 || p.ts - points[i - 1].ts > gapMs;
      d += `${gap ? 'M' : 'L'}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`;
    });
    const yTicks = [0, yMax / 2, yMax];
    const xTicks = [start, start + (end - start) / 2, end];
    return { x, y, d, yTicks, xTicks, plotW };
  }, [points, width, minMax, spanMs, gapMs]);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(geo.x(points[i].ts) - px) < Math.abs(geo.x(points[best].ts) - px)) best = i;
    }
    setHover(best);
  };

  const hp = hover !== null ? points[hover] : null;
  const latest = points.at(-1);

  return (
    // min-w-0: in a grid, shrink to the column instead of staying as wide as the first drawing.
    <div className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-medium text-neutral-200">{title}</h3>
        <button onClick={() => setShowTable(!showTable)} className="text-xs text-neutral-500 hover:text-neutral-300">
          {showTable ? 'Show chart' : 'Show table'}
        </button>
      </div>

      {showTable ? (
        <div className="max-h-[170px] overflow-auto text-xs">
          <table className="w-full tabular-nums">
            <thead className="sticky top-0 bg-neutral-900 text-left text-neutral-500">
              <tr>
                <th className="py-1 font-normal">Time</th>
                <th className="py-1 text-right font-normal">{title}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.ts} className="border-t border-neutral-800">
                  <td className="py-1 text-neutral-400">{new Date(p.ts).toLocaleString()}</td>
                  <td className="py-1 text-right">{format(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={wrap} className="relative">
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`${title} over time. ${points.length ? `Latest ${format(latest!.value)}.` : 'No data yet.'}`}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
            className="block"
          >
            {geo.yTicks.map((t, i) => (
              <g key={t}>
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.plotW}
                  y1={geo.y(t)}
                  y2={geo.y(t)}
                  stroke={i === 0 ? C.axis : C.grid}
                  strokeWidth={1}
                />
                <text x={PAD.left - 8} y={geo.y(t) + 4} textAnchor="end" fontSize={11} fill={C.inkSecondary} className="tabular-nums">
                  {format(t)}
                </text>
              </g>
            ))}
            {geo.xTicks.map((t, i) => (
              <text
                key={i}
                x={geo.x(t)}
                y={HEIGHT - 6}
                textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}
                fontSize={11}
                fill={C.inkSecondary}
              >
                {i === 2 ? 'Now' : multiDay ? dateLabel(t) : timeLabel(t)}
              </text>
            ))}

            {points.length > 0 && (
              <path d={geo.d} fill="none" stroke={C.series} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            )}
            {/* A lone point after a gap has no line, so mark the latest value. */}
            {latest && (
              <circle cx={geo.x(latest.ts)} cy={geo.y(latest.value)} r={4} fill={C.series} stroke={C.surface} strokeWidth={2} />
            )}

            {hp && (
              <g pointerEvents="none">
                <line x1={geo.x(hp.ts)} x2={geo.x(hp.ts)} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke={C.axis} strokeWidth={1} />
                <circle cx={geo.x(hp.ts)} cy={geo.y(hp.value)} r={5} fill={C.series} stroke={C.surface} strokeWidth={2} />
              </g>
            )}
          </svg>

          {points.length === 0 && (
            <p className="absolute inset-0 grid place-items-center text-sm text-neutral-500">
              Data appears once the server is online.
            </p>
          )}

          {hp && (
            <div
              className="pointer-events-none absolute top-0 rounded-md border border-white/10 bg-neutral-950/95 px-2.5 py-1.5 text-xs shadow-lg"
              style={{
                left: Math.min(Math.max(geo.x(hp.ts) - 60, 0), width - 130),
              }}
            >
              <div className="text-neutral-400">
                {multiDay ? new Date(hp.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : new Date(hp.ts).toLocaleTimeString()}
              </div>
              <div className="font-medium" style={{ color: C.inkPrimary }}>
                {title}: {format(hp.value)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
