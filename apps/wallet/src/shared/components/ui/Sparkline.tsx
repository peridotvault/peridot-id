import { useId, useMemo, useState } from "react";
import { HISTORY_RANGES, priceInCurrency, type HistoryPoint, type HistoryRange } from "../../data/market";
import type { Currency, Rates } from "../../data/currency";
import { Pressable } from "./Pressable";

/** Projection leg of the shared chart; also the legend swatch in Insight. */
export const FORECAST_COLOR = "#e8c04d";

/**
 * Price/value block shared by Home's total, the coin detail hero and Insight's
 * forecast: an area + line that fade in once per data change (base.css `graph-fade`).
 * `preserveAspectRatio="none"` lets the path stretch to the column, so the
 * stroke stays 1.5px via `non-scaling-stroke`. Hovering shows a vertical guide,
 * a dot on the line and the value at that point (the dot and tooltip are DOM
 * nodes: an SVG circle would stretch with the viewBox).
 * `points === null` means loading; an empty series draws nothing.
 */
export function Sparkline({
  points,
  range,
  onRange,
  currency,
  rates,
  plotClass = "h-32",
}: {
  points: HistoryPoint[] | null;
  range: HistoryRange;
  onRange: (range: HistoryRange) => void;
  currency: Currency;
  rates: Rates | null;
  /** Plot box: height, and a negative `mx` to bleed past the caller's padding. */
  plotClass?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        {HISTORY_RANGES.map((r) => (
          <Pressable key={r} onPress={() => onRange(r)} accessibilityState={{ selected: r === range }}>
            <span
              className={`rounded-md px-2 py-1 text-xs font-medium ${
                r === range ? "bg-elevated text-foreground" : "text-muted-foreground hover:bg-hover"
              }`}
            >
              {r === "ALL" ? "All" : r}
            </span>
          </Pressable>
        ))}
      </div>
      <Chart points={points} rangeKey={range} currency={currency} rates={rates} plotClass={plotClass} />
    </div>
  );
}

/**
 * The plot itself, without range tabs, so a caller with its own controls
 * (Insight's horizons) gets the same hover, guide, dot and tooltip. With
 * `forecast`, the real line keeps the accent colour, the projection continues
 * in yellow, and the divider sits on the last real point — wherever that is,
 * so a young portfolio simply shows more forecast than actual.
 */
export function Chart({
  points,
  rangeKey,
  currency,
  rates,
  forecast,
  forecastBand,
  historyLabel = "Actual",
  plotClass = "h-32",
  series,
  formatValue,
}: {
  points?: HistoryPoint[] | null;
  rangeKey: string;
  currency: Currency;
  rates: Rates | null;
  /** Projection points in USD, appended after the real series. */
  forecast?: { t: number; value: number }[] | null;
  /** Pointwise P10–P90 of illustrative simulations; not a confidence interval. */
  forecastBand?: { t: number; low: number; high: number }[];
  historyLabel?: string;
  /** Plot box class (default matches the Home card). */
  plotClass?: string;
  /** Multi-line mode (Insight's good/bad case): one colour per line, no area,
   *  the tooltip lists them all. The lines must share one t grid. Ignores
   *  `points`/`forecast`. */
  series?: { label: string; color: string; points: { t: number; value: number }[] }[];
  /** Tooltip number format in multi-line mode. */
  formatValue?: (value: number) => string;
}) {
  const gid = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);
  // Long ranges come back dense; 180 points is plenty for the card width.
  const step = Math.max(1, Math.ceil((points?.length ?? 0) / 180));
  const sampled = useMemo(
    () => (points ?? []).filter((_, i) => i % step === 0 || i === (points?.length ?? 1) - 1),
    [points, step],
  );
  const future = useMemo(() => forecast ?? [], [forecast]);
  const lines = series ?? null;
  if (!points && !lines) {
    return <div className={`${plotClass} animate-pulse rounded-md bg-elevated/60`} aria-hidden />;
  }
  const timeline = lines ? (lines[0]?.points ?? []) : [...sampled, ...future];
  if (timeline.length < 2) return <div className={`${plotClass}`} aria-hidden />;
  const values = lines ? lines.flatMap((l) => l.points.map((p) => p.value)) : [...timeline.map((p) => p.value), ...(forecastBand ?? []).flatMap((p) => [p.low, p.high])];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const t0 = timeline[0].t;
  const timeSpan = timeline[timeline.length - 1].t - t0 || 1;
  // 4..96 keeps headroom so the line never touches the edges.
  const x = (t: number) => ((t - t0) / timeSpan) * 100;
  const y = (value: number) => 96 - ((value - min) / span) * 92;
  const path = (arr: { t: number; value: number }[]) =>
    arr.length ? `M${arr.map((p) => `${x(p.t).toFixed(2)},${y(p.value).toFixed(2)}`).join("L")}` : "";
  const realLine = path(sampled);
  const lastReal = sampled.length ? sampled[sampled.length - 1] : null;
  const futureLine = path(future.length && lastReal ? [lastReal, ...future] : future);
  const splitX = future.length && lastReal ? x(lastReal.t) : null;
  const stroke = lines
    ? lines.map((l) => `${l.label}-${l.points.length}`).join("|")
    : `${rangeKey}-${sampled.length}-${future.length}`;
  const at = hover === null ? null : timeline[hover];
  const point = at === null ? null : { x: x(at.t), y: y(at.value) };
  const isForecast = hover !== null && hover >= sampled.length && future.length > 0;
  const atBand = isForecast && at ? forecastBand?.find((p) => p.t === at.t) : undefined;
  const format = formatValue ?? ((v: number) => `${currency} ${tooltipValue(v, currency, rates)}`);
  return (
    <div
      className={`relative ${plotClass}`}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        // Time-based lookup: the projection points are far apart, an index
        // would snap to the wrong side of the divider.
        const t = t0 + ((e.clientX - rect.left) / rect.width) * timeSpan;
        let best = 0;
        let bestDelta = Infinity;
        timeline.forEach((p, i) => {
          const delta = Math.abs(p.t - t);
          if (delta < bestDelta) {
            bestDelta = delta;
            best = i;
          }
        });
        setHover(best);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="h-full w-full text-accent"
        role="img"
        aria-label={
          lines
            ? `${lines.map((l) => l.label).join(" vs ")}, ${rangeKey}`
            : `${historyLabel} value trend, ${rangeKey}${future.length ? ", with illustrative simulation" : ""}${forecastBand?.length ? " and pointwise P10–P90 range" : ""}`
        }
      >
        <defs>
          <linearGradient id={`bg-${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.24" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {!lines && sampled.length > 1 && (
          <path
            key={`a-${stroke}`}
            d={`${realLine}L${x(lastReal?.t ?? t0).toFixed(2)},100L0,100Z`}
            fill={`url(#bg-${gid})`}
            className="graph-fade"
          />
        )}
        {!lines && splitX !== null && (
          <line
            x1={splitX}
            y1={0}
            x2={splitX}
            y2={100}
            stroke={FORECAST_COLOR}
            strokeWidth={1}
            strokeOpacity={0.35}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {!lines && sampled.length > 1 && (
          <path
            key={`l-${stroke}`}
            d={realLine}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="graph-fade"
          />
        )}
        {!lines && future.length > 1 && !!forecastBand?.length && (
          <path
            d={forecastBand?.length ? `${path(forecastBand.map((p) => ({ t: p.t, value: p.high })))}L${[...forecastBand].reverse().map((p) => `${x(p.t).toFixed(2)},${y(p.low).toFixed(2)}`).join("L")}Z` : ""}
            fill={FORECAST_COLOR}
            fillOpacity={0.12}
          />
        )}
        {!lines && future.length > 1 && (
          <path
            key={`f-${stroke}`}
            d={futureLine}
            fill="none"
            stroke={FORECAST_COLOR}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="graph-fade"
          />
        )}
        {lines?.map((l) => (
          <path
            key={`m-${l.label}-${stroke}`}
            d={path(l.points)}
            fill="none"
            stroke={l.color}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="graph-fade"
          />
        ))}
        {point && at && (
          <line
            x1={point.x}
            y1={0}
            x2={point.x}
            y2={100}
            stroke={isForecast ? FORECAST_COLOR : "currentColor"}
            strokeWidth={1}
            strokeOpacity={0.35}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {lines && at
        ? lines.map((l, i) => (
            /* Every line is built on the same t grid, so the hover index is
               the point index. */
            <span
              key={`d-${l.label}`}
              aria-hidden
              className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-sm"
              style={{ left: `${x(at.t)}%`, top: `${y(lines[i].points[hover ?? 0].value)}%`, backgroundColor: l.color }}
            />
          ))
        : point && (
            <span
              aria-hidden
              className={`pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-sm ${
                isForecast ? "" : "bg-accent"
              }`}
              style={{ left: `${point.x}%`, top: `${point.y}%`, backgroundColor: isForecast ? FORECAST_COLOR : undefined }}
            />
          )}
      {at && point && (
        <div
          className={`pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md border border-border bg-elevated px-2 py-1 font-sans text-xs text-foreground shadow-lg ${
            point.x > 50 ? "-translate-x-full" : ""
          } ${lines ? "flex flex-col gap-1 font-sans" : ""}`}
          style={{ left: `${point.x}%` }}
        >
          <span className="text-muted-foreground">{hoverLabel(at.t)}</span>
          {lines
            ? lines.map((l, i) => (
                <span key={`t-${l.label}`} className="flex flex-row items-center justify-between gap-3">
                  <span className="flex flex-row items-center gap-2 text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-sm" style={{ backgroundColor: l.color }} />
                    {l.label}
                  </span>
                  <span>{format(l.points[hover ?? 0].value)}</span>
                </span>
              ))
            : (
                <span>
                  {forecast ? (
                    <span
                      className={isForecast ? "" : "text-muted-foreground"}
                      style={isForecast ? { color: FORECAST_COLOR } : undefined}
                    >
                      {isForecast ? "Simulation" : historyLabel} ·{" "}
                    </span>
                  ) : null}
                  {format(at.value)}
                  {atBand && <span className="block text-muted-foreground">P10–P90 · {format(atBand.low)} – {format(atBand.high)}</span>}
                </span>
              )}
        </div>
      )}
    </div>
  );
}

/** Tooltip: "Dec 4, 2026 12:00 PM" — one line, same for every range. */
function hoverLabel(t: number): string {
  const d = new Date(t);
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${date} ${time}`;
}

/** Two decimals in both currencies ("1.234,56 IDR" / "1,234.56 USD"). */
function tooltipValue(usd: number, currency: Currency, rates: Rates | null): string {
  const n = priceInCurrency(usd, currency, rates).toLocaleString(currency === "IDR" ? "id-ID" : "en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  return currency === "IDR" ? `${n} IDR` : `$${n}`;
}
