import type { ChartMarker, ChartPoint, MarkerKind, MoneyUnit } from '../sheet';

export function AccountChart({
  points,
  markers,
  startValue,
  startLabel,
  yDomain,
  yTicks,
  xTicks,
  unit,
  smooth,
}: {
  points: ChartPoint[];
  markers: ChartMarker[];
  startValue: number | null;
  startLabel: string;
  yDomain: [number, number];
  yTicks: number[];
  xTicks: Array<{ x: number; label: string }>;
  unit: MoneyUnit;
  smooth: boolean;
}) {
  if (points.length === 0) {
    return (
      <div className="flex h-[280px] items-center text-sm text-muted sm:h-[340px]">
        Waiting for the desk to report equity. Start the loop with npm run paper.
      </div>
    );
  }

  const width = 1000;
  const height = 300;
  const pad = { l: 64, r: 108, t: 16, b: 32 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const xs = points.map((point) => point.x);
  const xMin = Math.min(...xs, ...xTicks.map((tick) => tick.x));
  const xMax = Math.max(...xs, ...xTicks.map((tick) => tick.x));
  const [yMin, yMax] = yDomain;
  const xOf = (x: number) => pad.l + ((x - xMin) / (xMax - xMin || 1)) * innerW;
  const yOf = (value: number) => pad.t + ((yMax - value) / (yMax - yMin || 1)) * innerH;
  const plotted = points.map((point) => ({ px: xOf(point.x), py: yOf(point.value) }));
  const path = smooth ? smoothPath(plotted) : stepPath(plotted);
  const startY = startValue === null ? null : yOf(startValue);
  const baseline = pad.t + innerH;
  const last = plotted[plotted.length - 1];
  const first = plotted[0];
  const area = first && last ? `${path} L ${last.px} ${baseline} L ${first.px} ${baseline} Z` : '';

  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Account value" className="h-[280px] w-full sm:h-[340px]">
      {yTicks.map((tick) => (
        <g key={tick}>
          <line x1={pad.l} x2={width - pad.r} y1={yOf(tick)} y2={yOf(tick)} stroke="#2a3142" strokeWidth="1" />
          <text x={pad.l - 10} y={yOf(tick) + 4} textAnchor="end" className="fill-muted" fontSize="12" fontFamily="IBM Plex Mono, ui-monospace, monospace">
            {formatAxis(tick, unit)}
          </text>
        </g>
      ))}
      {xTicks.map((tick) => (
        <text key={tick.label + tick.x} x={xOf(tick.x)} y={height - 8} textAnchor="middle" className="fill-muted" fontSize="12" fontFamily="IBM Plex Mono, ui-monospace, monospace">
          {tick.label}
        </text>
      ))}
      {area ? <path d={area} fill="#e8b323" fillOpacity="0.16" /> : null}
      {startY !== null ? (
        <g>
          <line x1={pad.l} x2={width - pad.r} y1={startY} y2={startY} stroke="#9398a8" strokeDasharray="4 4" strokeWidth="1" />
          <text x={width - pad.r + 8} y={startY + 4} className="fill-muted" fontSize="12" fontFamily="IBM Plex Mono, ui-monospace, monospace">
            {startLabel}
          </text>
        </g>
      ) : null}
      <path d={path} fill="none" stroke="#e8b323" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
      {markers.map((marker, index) => (
        <Marker key={`${marker.kind}-${marker.x}-${index}`} x={xOf(marker.x)} y={yOf(marker.value)} kind={marker.kind} />
      ))}
    </svg>
  );
}

export function ChartLegend() {
  return (
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M6 1.2 10.4 10.2H1.6Z" fill="#3dcc8e" stroke="#12151d" strokeWidth="0.8" />
        </svg>
        Buy
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4" fill="#ff5d5d" />
        </svg>
        Sell for profit
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.2 2.2 9.8 9.8M9.8 2.2 2.2 9.8" stroke="#ff5d5d" strokeWidth="1.6" />
        </svg>
        Stop-loss hit
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true">
          <path d="M1 4h20" stroke="#9398a8" strokeDasharray="3 3" />
        </svg>
        starting balance
      </span>
    </div>
  );
}

function Marker({ x, y, kind }: { x: number; y: number; kind: MarkerKind }) {
  if (kind === 'buy') {
    return <path d={`M ${x} ${y - 7} L ${x + 6.2} ${y + 5} L ${x - 6.2} ${y + 5} Z`} fill="#3dcc8e" stroke="#12151d" strokeWidth="1" />;
  }
  if (kind === 'sell') return <circle cx={x} cy={y} r="5" fill="#ff5d5d" />;
  return (
    <path d={`M ${x - 5} ${y - 5} L ${x + 5} ${y + 5} M ${x + 5} ${y - 5} L ${x - 5} ${y + 5}`} stroke="#ff5d5d" strokeWidth="1.8" />
  );
}

function stepPath(points: Array<{ px: number; py: number }>): string {
  const first = points[0];
  if (!first) return '';
  let path = `M ${first.px} ${first.py}`;
  for (const point of points.slice(1)) path += ` H ${point.px} V ${point.py}`;
  return path;
}

function smoothPath(points: Array<{ px: number; py: number }>): string {
  const first = points[0];
  if (!first) return '';
  if (points.length === 1) return `M ${first.px} ${first.py}`;
  let path = `M ${first.px} ${first.py}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[index - 1] ?? points[index];
    const p1 = points[index];
    const p2 = points[index + 1];
    const p3 = points[index + 2] ?? p2;
    if (!p0 || !p1 || !p2 || !p3) continue;
    const c1x = p1.px + (p2.px - p0.px) / 6;
    const c1y = p1.py + (p2.py - p0.py) / 6;
    const c2x = p2.px - (p3.px - p1.px) / 6;
    const c2y = p2.py - (p3.py - p1.py) / 6;
    path += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.px} ${p2.py}`;
  }
  return path;
}

function formatAxis(value: number, unit: MoneyUnit): string {
  if (unit === 'usd') return `$${Math.round(value).toLocaleString('en-US')}`;
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
