import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconButton } from "../../shared/components/ui/IconButton";
import { Bird, Cat, ChartLine, Gauge, Minus, Plus, Rabbit } from "../../shared/components/icons";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { Card } from "../../shared/components/ui/Card";
import { AmountRow } from "../../shared/components/ui/AmountRow";
import { Label } from "../../shared/components/ui/Label";
import { NumberField } from "../../shared/components/ui/NumberField";
import { Pressable } from "../../shared/components/ui/Pressable";
import { BottomSheet, SheetSection } from "../../shared/components/ui/BottomSheet";
import { UIButton } from "../../shared/components/ui/UIButton";
import { formatAmount, formatFixed, type Currency } from "../../shared/data/currency";
import { Chart, FORECAST_COLOR } from "../../shared/components/ui/Sparkline";
import { buildHistorySeries, getPriceHistoryDays, type HistoryLeg, type HistoryPoint } from "../../shared/data/market";
import { parseAmountInput } from "../../shared/data/numberInput";
import { readPref, writePref } from "../../shared/data/db";
import { historyAsset, type Coin, type InsightSnapshot } from "../../feat/chain/utils/coins";
import {
  BUCKETS,
  bucketOf,
  HORIZON_MONTHS,
  HORIZONS,
  PROFILES,
  profileOfLevel,
  projectionPoints,
  projectValue,
  REAL_SHARE,
  type Bucket,
  type Horizon,
} from "../../feat/chain/utils/insight";

const RISK_PREF_KEY = "pid:insight:risk";
/** Middle of the scale, i.e. the Moderate band. */
const DEFAULT_LEVEL = 6;
/** The level's animal: slow and safe → fast → predator. Lucide has no deer or
 *  tiger, so the ladder is rabbit → bird → cat. */
const PROFILE_ICONS = { conservative: Rabbit, balanced: Bird, aggressive: Cat } as const;
const DAY_MS = 86_400_000;

const pct = (share: number) => `${formatFixed(share * 100, 1)}%`;

// Data-viz palette: brand green first, then hues far enough apart to read as
// separate slices on the dark card. Not UI accents — no button uses these.
const BUCKET_FILL: Record<Bucket, string> = {
  Crypto: "#87e08b",
  Stablecoins: "#3f7f5f",
  Gold: "#d9b45b",
  Stocks: "#7f9cd8",
  ETFs: "#a58ac9",
};

/** Screen title row; actions exist only once there is data to act on. */
function InsightHead({ actions }: { actions?: ReactNode }) {
  return (
    <Section className="border-t-0">
      <SectionHead className="pb-0">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-foreground">Insight</h1>
          {actions}
        </div>
      </SectionHead>
    </Section>
  );
}

/** Placeholder with the real blocks' height, so the page never jumps on load. */
function SkeletonBlock({ className }: { className: string }) {
  return <div aria-hidden className={`animate-pulse rounded-lg bg-elevated/60 motion-reduce:animate-none ${className}`} />;
}

/** Donut of bucket shares. SVG strokes (not a conic-gradient div) so the
 *  geometry is exact and nothing needs a pill radius. Hovering a slice widens
 *  it, dims the rest, and floats the same value card Sparkline shows. */
function AllocationChart({
  slices,
  label = "Allocation",
}: {
  slices: { bucket: Bucket; share: number }[];
  label?: string;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<{ bucket: Bucket; x: number; y: number; flip: boolean } | null>(null);
  const active = hover?.bucket ?? null;
  const R = 40;
  const CIRC = 2 * Math.PI * R;
  let offset = 0;
  const drawn = slices
    .filter((s) => s.share > 0)
    .map((s) => {
      const len = s.share * CIRC;
      const circle = (
        <circle
          key={s.bucket}
          cx="50"
          cy="50"
          r={R}
          fill="none"
          stroke={BUCKET_FILL[s.bucket]}
          strokeWidth={active === s.bucket ? 18 : 14}
          opacity={active === null || active === s.bucket ? 1 : 0.35}
          strokeDasharray={`${len} ${CIRC - len}`}
          strokeDashoffset={-offset}
          transform="rotate(-90 50 50)"
          onPointerMove={(e) => {
            const rect = box.current?.getBoundingClientRect();
            if (!rect) return;
            const x = e.clientX - rect.left;
            setHover({ bucket: s.bucket, x, y: e.clientY - rect.top, flip: x > rect.width * 0.6 });
          }}
          onPointerLeave={() => setHover(null)}
          className="cursor-pointer transition-[stroke-width,opacity] duration-200 ease-out motion-reduce:transition-none"
        />
      );
      offset += len;
      return circle;
    });
  const summary = slices
    .filter((s) => s.share > 0)
    .map((s) => `${s.bucket} ${pct(s.share)}`)
    .join(", ");
  const hovered = slices.find((s) => s.bucket === active) ?? null;
  return (
    <div className="flex flex-col gap-4">
      <div ref={box} className="relative w-fit self-center">
        <svg viewBox="0 0 100 100" role="img" aria-label={`Allocation: ${summary}`} className="h-40 w-40">
          <circle cx="50" cy="50" r={R} fill="none" stroke="var(--color-elevated)" strokeWidth="14" />
          {drawn}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
        {hover && hovered && (
          <div
            className={`pointer-events-none absolute z-10 -translate-y-full whitespace-nowrap rounded-md border border-border bg-elevated px-2 py-1 shadow-lg ${
              hover.flip ? "-translate-x-full" : ""
            }`}
            style={{ left: hover.x, top: hover.y - 8 }}
          >
            <span className="block text-xs text-muted-foreground">{hover.bucket}</span>
            <span className="font-sans text-xs text-foreground">{pct(hovered.share)}</span>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3">
        {slices.map(({ bucket, share }) => (
          <div
            key={bucket}
            className={`flex flex-row items-baseline justify-between gap-3 transition-opacity duration-200 ease-out motion-reduce:transition-none ${
              active === null || active === bucket ? "opacity-100" : "opacity-50"
            }`}
          >
            <span className="flex flex-row items-baseline gap-2 text-sm text-foreground">
              <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: BUCKET_FILL[bucket] }} />
              {bucket}
            </span>
            <span className="font-sans text-xs text-muted-foreground">{pct(share)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Two paths of the same portfolio: yellow compounds the profile's yearly
 *  gain, red compounds its downside. Both start at today's balance and share
 *  one t grid, which the chart's hover relies on. */
function scenarioSeries(total: number, up: number, down: number, years: number) {
  const samples = 24;
  const points = (rate: number) =>
    Array.from({ length: samples + 1 }, (_, i) => {
      const step = (i / samples) * years;
      return { t: Date.now() + step * 365 * DAY_MS, value: total * Math.max(0.05, 1 + rate) ** step };
    });
  return [
    { label: "Good case", color: FORECAST_COLOR, points: points(up) },
    { label: "Bad case", color: "var(--color-danger)", points: points(down) },
  ];
}

/** Horizon chips: forecast card, risk drawer and projection sheet. */
function HorizonTabs({ value, onChange }: { value: Horizon; onChange: (h: Horizon) => void }) {
  return (
    <div className="flex flex-row gap-2">
      {HORIZONS.map((h) => (
        <Pressable
          key={h}
          onPress={() => onChange(h)}
          accessibilityLabel={h}
          accessibilityState={{ selected: value === h }}
        >
          <span
            className={`rounded-md px-2 py-1 text-xs font-medium ${
              value === h ? "bg-elevated text-foreground" : "text-muted-foreground hover:bg-hover"
            }`}
          >
            {h}
          </span>
        </Pressable>
      ))}
    </div>
  );
}

export function Insight({
  snapshot,
  onGoHome,
}: {
  /** Home's last portfolio (fresh, or restored from the device cache). */
  snapshot: InsightSnapshot | null;
  /** Empty state: the portfolio needs Home to load it first. */
  onGoHome: () => void;
}) {
  const coins = snapshot?.coins ?? [];
  const total = snapshot?.total ?? 0;
  const currency = snapshot?.currency ?? "IDR";
  const rates = snapshot?.rates ?? null;
  const idrPerUsd = rates?.idrPerUsd ?? 16000;
  const toDisplay = useMemo(
    () => (usd: number) => (currency === "USD" ? usd : usd * idrPerUsd),
    [currency, idrPerUsd],
  );

  // Chart legs: same shape Home's total uses, plus the fiat ledger as a flat
  // leg so the actual line ends at the balance Home shows.
  const legs = useMemo<HistoryLeg[]>(() => {
    const list: HistoryLeg[] = coins.map((c) => {
      const units = Number(c.raw) / 10 ** c.decimals;
      return { id: historyAsset(c), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
    });
    const coinsUsd = list.reduce((sum, l) => sum + l.valueUsd, 0);
    const cashUsd = Math.max(0, total / (currency === "USD" ? 1 : idrPerUsd) - coinsUsd);
    if (cashUsd > 0) list.push({ id: null, units: 0, valueUsd: cashUsd });
    return list;
  }, [coins, currency, idrPerUsd, total]);

  // Forecast: the real leg fills REAL_SHARE of the time axis and the yellow
  // projection continues from the current total to the end of the horizon.
  // Real months = share/(1-share) so the split lands on the requested share;
  // young portfolios simply have less history and the forecast fills more.
  const [horizon, setHorizon] = useState<Horizon>("1Y");
  const [real, setReal] = useState<HistoryPoint[] | null>(null);
  const months = HORIZON_MONTHS[horizon];
  const share = REAL_SHARE[horizon];
  useEffect(() => {
    let alive = true;
    setReal(null);
    const days = (months * share) / (1 - share) * 30.44;
    const ids = [...new Set(legs.map((l) => l.id).filter((id): id is string => id !== null))];
    if (ids.length === 0) {
      setReal([]);
      return;
    }
    Promise.all(ids.map(async (id) => [id, await getPriceHistoryDays(id, days)] as const)).then((pairs) => {
      if (!alive) return;
      setReal(
        buildHistorySeries(
          legs,
          new Map(pairs.filter((p): p is [string, [number, number][]] => p[1] !== null)),
        ),
      );
    });
    return () => {
      alive = false;
    };
  }, [horizon, legs, months, share]);

  // Allocation. Coin values are USD in the model; the fiat ledger is the only
  // display-currency number, so it is derived as the remainder of the total.
  const buckets = useMemo(() => {
    const sums = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>;
    let coinsDisplay = 0;
    for (const c of coins) {
      if (c.priceUsd === undefined) continue;
      const value = toDisplay((Number(c.raw) / 10 ** c.decimals) * c.priceUsd);
      if (!Number.isFinite(value) || value <= 0) continue;
      sums[bucketOf(c)] += value;
      coinsDisplay += value;
    }
    const cash = Math.max(0, total - coinsDisplay);
    sums.Stablecoins += cash;
    return BUCKETS.map((bucket) => ({ bucket, value: sums[bucket], share: total > 0 ? sums[bucket] / total : 0 }));
  }, [coins, toDisplay, total]);

  const shareOf = (bucket: Bucket) => buckets.find((b) => b.bucket === bucket)?.share ?? 0;

  const top = useMemo(() => {
    let best: { coin: Coin; value: number } | null = null;
    for (const c of coins) {
      if (c.priceUsd === undefined) continue;
      const value = toDisplay((Number(c.raw) / 10 ** c.decimals) * c.priceUsd);
      if (!best || value > best.value) best = { coin: c, value };
    }
    return best;
  }, [coins, toDisplay]);
  const topShare = top && total > 0 ? top.value / total : 0;

  // Risk, read from the real portfolio: HHI over the buckets (fiat cash is real
  // exposure too). 1/1.0 = one asset, 1/5 = perfectly even.
  const hhi = buckets.reduce((sum, b) => sum + b.share ** 2, 0);
  const riskLevel = total <= 0 ? "—" : hhi < 0.3 ? "Low" : hhi < 0.55 ? "Moderate" : "High";
  const riskTone = riskLevel === "High" ? "text-danger" : riskLevel === "Low" ? "text-success" : "text-foreground";
  const riskDot = riskLevel === "High" ? "bg-danger" : riskLevel === "Low" ? "bg-success" : "bg-muted-foreground";

  // Risk level (1–10) is a user-set preference: IndexedDB pref, same store the
  // other wallet preferences use. The level picks the target allocation.
  const [level, setLevel] = useState(DEFAULT_LEVEL);
  const [showRisk, setShowRisk] = useState(false);
  const [scenarioHorizon, setScenarioHorizon] = useState<Horizon>("5Y");
  useEffect(() => {
    readPref<{ level: number }>(RISK_PREF_KEY).then((stored) => {
      const n = stored?.level;
      if (typeof n !== "number" || n < 1 || n > 10) return;
      setLevel(Math.round(n * 2) / 2);
    });
  }, []);
  const setRiskLevel = (next: number) => {
    const clamped = Math.min(10, Math.max(1, Math.round(next * 2) / 2));
    setLevel(clamped);
    void writePref(RISK_PREF_KEY, { level: clamped });
  };
  const activeProfile = PROFILES[profileOfLevel(level)];
  const ProfileIcon = PROFILE_ICONS[profileOfLevel(level)];
  const targetSlices = BUCKETS.map((bucket) => ({ bucket, share: activeProfile.target[bucket] / 100 }));

  // Risk drawer chart: the two paths, plus the growth they reach over the
  // chosen horizon (the percentages beside the chips and under the plot).
  const scenarioYears = HORIZON_MONTHS[scenarioHorizon] / 12;
  const goodReturn = (1 + activeProfile.annualReturn) ** scenarioYears - 1;
  const badReturn = Math.max(0.05, 1 - activeProfile.vol * 2) ** scenarioYears - 1;
  const scenarioLines = scenarioSeries(total, activeProfile.annualReturn, -activeProfile.vol * 2, scenarioYears);

  // Projection drawer: step 1 takes the contribution, step 2 shows the chart
  // and the compounded balance at each horizon. The page chart never reads it.
  const [showProjection, setShowProjection] = useState(false);
  const [projectionStep, setProjectionStep] = useState<"input" | "result">("input");
  const [projectionHorizon, setProjectionHorizon] = useState<Horizon>(horizon);
  const [perYear, setPerYear] = useState(false);
  const [monthly, setMonthly] = useState("");
  const contribution = parseAmountInput(monthly);
  const perMonth = perYear ? contribution / 12 : contribution;
  const projectionMonths = HORIZON_MONTHS[projectionHorizon];
  // The page chart compounds the existing balance only: the drawer's
  // contribution is a separate scenario and must not move the page forecast.
  const forecastPoints = (contributionPerMonth: number, horizonMonths: number) => {
    const now = Date.now();
    const toUsd = currency === "USD" ? 1 : idrPerUsd;
    return projectionPoints({
      total,
      monthly: contributionPerMonth,
      months: horizonMonths,
      annualReturn: activeProfile.annualReturn,
      samples: horizonMonths,
    }).map((p) => ({ t: now + p.month * 30.44 * DAY_MS, value: p.value / toUsd }));
  };
  const forecast = useMemo(() => forecastPoints(0, months), [activeProfile.annualReturn, currency, idrPerUsd, months, total]);
  const scenario = useMemo(
    () => forecastPoints(perMonth, projectionMonths),
    [activeProfile.annualReturn, currency, idrPerUsd, perMonth, projectionMonths, total],
  );
  const horizonReturn =
    total > 0 ? projectValue({ total, monthly: 0, years: months / 12, annualReturn: activeProfile.annualReturn }).future / total - 1 : 0;
  const projectionResult = projectValue({
    total,
    monthly: perMonth,
    years: projectionMonths / 12,
    annualReturn: activeProfile.annualReturn,
  });

  // Suggestions, one section: the actions (buckets off the profile target,
  // biggest gap first) and the observations that explain them. A bucket that is
  // already on target is not advice, so it is not listed — the footnote carries
  // the target source instead.
  const actions = useMemo(
    () =>
      BUCKETS.map((bucket) => {
        const current = shareOf(bucket) * 100;
        const target = activeProfile.target[bucket];
        return { bucket, current, target, delta: current - target };
      })
        .filter((a) => Math.abs(a.delta) >= 5)
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)),
    [buckets, activeProfile],
  );

  const insights = useMemo(() => {
    const lines: string[] = [];
    const stableShare = shareOf("Stablecoins");
    if (top && topShare > 0.5) {
      lines.push(`${top.coin.symbol ?? top.coin.name} is ${pct(topShare)} of the portfolio — one asset drives most of the outcome.`);
    }
    if (stableShare < 0.1 && total > 0) {
      lines.push("Stablecoins and cash are under 10% — a market drawdown would hit the whole balance.");
    } else if (stableShare > 0.6) {
      lines.push(`${pct(stableShare)} sits in stablecoins and cash: low volatility, and low growth.`);
    }
    if (coins.length > 0 && coins.length < 3) {
      lines.push("Fewer than three assets — unrelated assets would lower single-asset risk.");
    }
    return lines;
  }, [coins.length, top, topShare, total, buckets]);

  // Nothing to show yet: no snapshot at all (first visit on this device before
  // Home ever loaded), or Home's first paint still loading with a zero total.
  // Skeleton blocks hold the layout instead of a sentence that looks like an
  // answer; Home publishes on first paint and the finished read is cached, so
  // later visits paint real numbers.
  if (snapshot === null || (!snapshot.complete && total <= 0)) {
    return (
      <div className="flex flex-1 flex-col" role="status" aria-busy="true" aria-label="Loading your portfolio">
        <InsightHead />
        <Section>
          <SectionTitle>Portfolio forecast</SectionTitle>
          <SectionHead className="flex flex-col gap-3 pt-0">
            <SkeletonBlock className="h-40" />
            <SkeletonBlock className="h-3 w-2/3" />
          </SectionHead>
        </Section>
        <Section>
          <SectionTitle>Asset allocation</SectionTitle>
          <SectionHead className="flex flex-col gap-3 pt-0">
            <SkeletonBlock className="h-32" />
            <SkeletonBlock className="h-3 w-1/2" />
          </SectionHead>
        </Section>
      </div>
    );
  }

  if (total <= 0) {
    return (
      <div className="flex flex-1 flex-col">
        <InsightHead />
        <Section>
          <SectionHead className="flex flex-col items-start gap-4">
            <p className="text-sm leading-5 text-muted-foreground">
              Nothing to analyse yet — fund the smart account or add a source on Home, then come back.
            </p>
            <UIButton title="Go to Home" variant="outline" onPress={onGoHome} />
          </SectionHead>
        </Section>
      </div>
    );
  }

  return (
    <div className="graph-fade flex flex-1 flex-col">
      <InsightHead
        actions={
          <div className="flex items-center gap-2">
            <IconButton
              label="Projection"
              icon={<ChartLine size={16} className="text-foreground" />}
              onPress={() => {
                setProjectionStep("input");
                setProjectionHorizon(horizon);
                setShowProjection(true);
              }}
            />
            <IconButton
              label="Risk profile"
              icon={<Gauge size={16} className="text-foreground" />}
              onPress={() => setShowRisk(true)}
            />
          </div>
        }
      />

      <Section className="border-t-0">
        <SectionTitle>Portfolio forecast</SectionTitle>
      <SectionHead className="flex flex-col gap-4 pt-0">
          <Card className="flex flex-col gap-4 p-4">
            <div className="flex flex-row items-center justify-between gap-2">
              <HorizonTabs value={horizon} onChange={setHorizon} />
              <span
                className="font-sans text-xs font-medium"
                style={{ color: FORECAST_COLOR }}
                title={`${horizon} forecast return`}
              >
                +{pct(horizonReturn)}
              </span>
            </div>
            <Chart points={real} rangeKey={horizon} currency={currency} rates={rates} forecast={forecast} />
            <div className="flex flex-row gap-4 text-xs text-muted-foreground">
              <span className="flex flex-row items-center gap-2">
                <span className="h-2 w-2 rounded-sm bg-accent" />
                Actual
              </span>
              <span className="flex flex-row items-center gap-2">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: FORECAST_COLOR }} />
                Forecast
              </span>
            </div>
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Asset allocation</SectionTitle>
      <SectionHead className="flex flex-col gap-4 pt-0">
          {/* Real portfolio, not the preference: these read the actual buckets. */}
          <div className="flex flex-row flex-wrap items-center gap-2">
            <span className="flex flex-row items-center gap-2 rounded-md border border-border bg-elevated px-2.5 py-1 text-xs">
              <span className={`h-2 w-2 rounded-sm ${riskDot}`} />
              <span className="text-muted-foreground">Risk</span>
              <span className={riskTone}>{riskLevel}</span>
            </span>
            <span className="flex flex-row items-center gap-2 rounded-md border border-border bg-elevated px-2.5 py-1 text-xs">
              <span className="text-muted-foreground">Top</span>
              <span className="font-sans text-foreground">
                {top ? `${top.coin.symbol ?? top.coin.name} ${pct(topShare)}` : "—"}
              </span>
            </span>
          </div>
          <Card className="flex flex-col gap-4 p-4">
            <AllocationChart slices={buckets} />
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Suggestion</SectionTitle>
        <SectionHead className="flex flex-col gap-4 pt-0">
            {insights.map((line) => (
              <p key={line} className="text-sm leading-5 text-muted-foreground">
                {line}
              </p>
            ))}
            {/* The actions are the highlight — the observations above are context. */}
            <Card className="flex flex-col gap-3 p-4">
              {actions.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {actions.map(({ bucket, current, target, delta }) => (
                    <AmountRow
                      key={bucket}
                      label={bucket}
                      value={
                        <span className="flex flex-row items-baseline gap-3">
                          <span className="text-muted-foreground">
                            {current.toFixed(0)}% → {target}%
                          </span>
                          <span className={delta > 0 ? "text-danger" : "text-success"}>
                            {delta > 0 ? "trim" : "add"} {Math.abs(delta).toFixed(0)}pt
                          </span>
                        </span>
                      }
                    />
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Every bucket is within 5 points of the {activeProfile.label.toLowerCase()} target.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Targets follow the {activeProfile.label.toLowerCase()} profile (level {level}/10). Balances and
                allocation only, no external model.
              </p>
            </Card>
        </SectionHead>
      </Section>

      {/* The profile is a 1–10 level, so it lives in a drawer behind the gauge
          action: +/− sets the level and the drawer pitches what that level
          means (mix, growth, downside) before the Suggestion follows it. */}
      <BottomSheet
        visible={showRisk}
        title="Risk profile"
        onClose={() => setShowRisk(false)}
        footer={
          <div className="flex flex-row items-center gap-2">
            <Card className="flex h-9 w-9 shrink-0 items-center justify-center">
              <ProfileIcon size={20} className="text-accent" aria-hidden />
            </Card>
            <span className="flex-1 font-sans text-sm font-semibold text-foreground">{activeProfile.label}</span>
            <div className="flex flex-row items-center gap-3">
              <IconButton
                size="sm"
                label="Lower risk"
                icon={<Minus size={14} className="text-foreground" />}
                onPress={() => setRiskLevel(level - 0.5)}
              />
              <span className="min-w-12 text-center font-sans text-sm text-foreground">
                {level.toFixed(1)}
                <span className="text-muted-foreground">/10</span>
              </span>
              <IconButton
                size="sm"
                label="Higher risk"
                icon={<Plus size={14} className="text-foreground" />}
                onPress={() => setRiskLevel(level + 0.5)}
              />
            </div>
          </div>
        }
      >
        <div className="flex flex-col">
          {/* Chart block: horizon chips on top, the plot bleeding past the
              sheet padding. */}
          <div className="flex flex-col gap-3 pb-4">
            <div className="flex flex-row items-center justify-between gap-2">
              <HorizonTabs value={scenarioHorizon} onChange={setScenarioHorizon} />
              <span className="font-sans text-xs font-medium" style={{ color: FORECAST_COLOR }}>
                +{pct(goodReturn)}
              </span>
            </div>
            <Chart
              series={scenarioLines}
              rangeKey={scenarioHorizon}
              currency={currency}
              rates={rates}
              plotClass="h-64 -mx-6"
              formatValue={(v) => formatAmount(v, currency)}
            />
            <div className="flex flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="flex flex-row items-center gap-4">
                <span className="flex flex-row items-center gap-2">
                  <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: FORECAST_COLOR }} />
                  Good case
                </span>
                <span className="flex flex-row items-center gap-2">
                  <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: "var(--color-danger)" }} />
                  Bad case
                </span>
              </span>
              <span className="font-sans text-danger">−{pct(-badReturn)}</span>
            </div>
          </div>
          {/* Section rail, same convention as the screens: `Section` owns the
              line, content owns the padding. */}
          <SheetSection>
            <Card className="p-4">
              <AllocationChart slices={targetSlices} label="Target" />
            </Card>
            <p className="text-xs text-muted-foreground">
              A prediction, and market volatility can make it wrong.
            </p>
          </SheetSection>
        </div>
      </BottomSheet>

      <BottomSheet visible={showProjection} title="Projection" onClose={() => setShowProjection(false)}>
        {projectionStep === "input" ? (
          <div className="flex flex-col gap-4">
            <Label>Investment ({currency})</Label>
            <NumberField
              className="[--placeholder:var(--color-muted-foreground)]"
              value={monthly}
              onChangeText={setMonthly}
            />
            {/* Tab bar under the field: what the entered amount is per. */}
            <div role="tablist" aria-label="Investment period" className="flex flex-row gap-1 rounded-md border border-border p-1">
              {([false, true] as const).map((yearly) => (
                <Pressable
                  key={String(yearly)}
                  className="flex-1"
                  onPress={() => setPerYear(yearly)}
                  accessibilityRole="tab"
                  accessibilityLabel={yearly ? "Per year" : "Per month"}
                  accessibilityState={{ selected: perYear === yearly }}
                >
                  <span
                    className={`rounded-sm px-2 py-1.5 text-center text-xs font-medium ${
                      perYear === yearly
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:bg-hover hover:text-foreground"
                    }`}
                  >
                    {yearly ? "Per year" : "Per month"}
                  </span>
                </Pressable>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Added at the current allocation, growing {pct(activeProfile.annualReturn)} a year from a{" "}
              {activeProfile.label.toLowerCase()} profile. An assumption, not a forecast.
            </p>
            <UIButton title="Done" className="w-full" onPress={() => setProjectionStep("result")} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <HorizonTabs value={projectionHorizon} onChange={setProjectionHorizon} />
            <Card className="flex flex-col gap-3 p-4">
              <Chart points={real} rangeKey={projectionHorizon} currency={currency} rates={rates} forecast={scenario} />
              <div className="flex flex-row gap-4 text-xs text-muted-foreground">
                <span className="flex flex-row items-center gap-2">
                  <span className="h-2 w-2 rounded-sm bg-accent" />
                  Actual
                </span>
                <span className="flex flex-row items-center gap-2">
                  <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: FORECAST_COLOR }} />
                  Forecast
                </span>
              </div>
            </Card>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Total Balance</span>
              <span className="font-sans text-2xl text-foreground">{formatAmount(projectionResult.future, currency)}</span>
            </div>
            <AllocationChart
              slices={buckets.map((b) => ({ bucket: b.bucket, share: b.share }))}
              label="Projected mix"
            />
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
