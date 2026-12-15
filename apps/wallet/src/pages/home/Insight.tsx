import { useEffect, useMemo, useState, type ReactNode } from "react";
import { IconButton } from "../../shared/components/ui/IconButton";
import { ArrowDownUp, Bird, Cat, ChartLine, Check, CircleHelp, Info, Minus, Plus, Rabbit, TriangleAlert } from "../../shared/components/icons";
import { Bar, BarChart, Cell, XAxis, type BarShapeProps } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "../../shared/components/ui/chart";
import { SkeletonBlock, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { Card } from "../../shared/components/ui/Card";
import { ListRow } from "../../shared/components/ui/ListRow";
import { Label } from "../../shared/components/ui/Label";
import { NumberField } from "../../shared/components/ui/NumberField";
import { Pressable } from "../../shared/components/ui/Pressable";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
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
  projectValue,
  REAL_SHARE,
  type Bucket,
  type Horizon,
} from "../../feat/chain/utils/insight";

import { InfoPopover } from "../../shared/components/ui/InfoPopover";
import {
  ASSET_STANDARDS,
  classifyStandard,
  historyModelFromSeries,
  portfolioModelFromClasses,
  resolveClassModels,
  simulateClassModel,
  type StandardKey,
} from "../../feat/chain/utils/assetStandards";


const RISK_PREF_KEY = "pid:insight:risk";
/** Middle of the scale, i.e. the Moderate band. */
const DEFAULT_LEVEL = 6;
/** The level's animal: slow and safe → fast → predator. Lucide has no deer or
 *  tiger, so the ladder is rabbit → bird → cat. */
const PROFILE_ICONS = { conservative: Rabbit, balanced: Bird, aggressive: Cat } as const;
const DAY_MS = 86_400_000;
const EMPTY_COINS: Coin[] = [];

const pct = (share: number) => `${formatFixed(share * 100, 1)}%`;

// Data-viz palette: brand green first, then hues far enough apart to read as
// separate slices on the dark card. Not UI accents — no button uses these.
// Asset-identity colours deliberately avoid the status palette
// (green / yellow / red) used by the target hatch.
const BUCKET_FILL: Record<Bucket, string> = {
  Crypto: "#7f9cd8",
  "Crypto ETFs": "#c07fd0",
  Stablecoins: "#78909c",
  Gold: "#b08968",
  Stocks: "#5fb3a8",
  "Equity ETFs": "#9a8fd8",
};

/** Fallback buy token for a bucket with no holding yet. Swap ignores a symbol
 *  it cannot trade and keeps its own default. */
const BUCKET_TARGET: Record<Bucket, string> = {
  Crypto: "SOL",
  "Crypto ETFs": "CMC20",
  Stablecoins: "USDC",
  Gold: "PAXG",
  Stocks: "AAPLX",
  "Equity ETFs": "SPYX",
};

/** Stable ids for the per-bar hatch pattern. */
const BUCKET_SLUG: Record<Bucket, string> = {
  Crypto: "crypto",
  "Crypto ETFs": "cryptoEtf",
  Stablecoins: "stablecoins",
  Gold: "gold",
  Stocks: "stocks",
  "Equity ETFs": "equityEtfs",
};

const ALLOCATION_CHART_CONFIG = {
  current: { label: "Current", color: "var(--color-accent)" },
  target: { label: "Target", color: "var(--color-muted-foreground)" },
} satisfies ChartConfig;

/** Screen title row: profile chip, mismatch warning, actions. */
function InsightHead({
  icon: Icon,
  label,
  level,
  onPress,
  warning,
  actions,
}: {
  icon: typeof Rabbit;
  label: string;
  level: number;
  onPress?: () => void;
  warning?: { gap: number; severe: boolean } | null;
  actions?: ReactNode;
}) {
  const content = (
    <span className="flex h-full items-center gap-2 px-3">
      <Icon size={16} className="text-accent" aria-hidden />
      <span>{label}</span>
      <span className="font-sans text-xs text-muted-foreground">{level.toFixed(1)}</span>
    </span>
  );
  const title = (
    <h1 className="h-full text-sm font-semibold text-foreground">
      {onPress ? (
        <Pressable
          className="h-full rounded-lg hover:bg-hover"
          style={{ flexDirection: "row" }}
          onPress={onPress}
          accessibilityLabel={`Risk profile: ${label}`}
        >
          {content}
        </Pressable>
      ) : (
        content
      )}
    </h1>
  );
  return (
    <Section className="border-t-0">
      <SectionHead className="pb-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Card className="h-10 p-0">{title}</Card>
            {warning && (
              <Pressable
                onPress={onPress}
                accessibilityLabel={`Portfolio risk is ${warning.gap} points above your profile. Review risk profile.`}
              >
                <span
                  title={`Holdings ${warning.gap} risk points above your profile`}
                  className={`flex h-10 items-center gap-1.5 rounded-md border px-2.5 ${
                    warning.severe
                      ? "border-danger/40 bg-danger/10 text-danger motion-safe:animate-pulse"
                      : "border-risk-moderate/40 bg-risk-moderate/10 text-risk-moderate"
                  }`}
                >
                  {warning.severe ? <TriangleAlert size={16} aria-hidden /> : <CircleHelp size={16} aria-hidden />}
                  <span className="font-sans text-xs font-semibold tabular-nums">+{warning.gap}</span>
                </span>
              </Pressable>
            )}
          </div>
          {actions}
        </div>
      </SectionHead>
    </Section>
  );
}

/** Current vs target mix: the shadcn ChartContainer wraps a 100% stacked
 *  Recharts bar with the standard ChartTooltipContent. One shared chart config
 *  also drives the tooltip labels/colours and the legend below. */
/** Target segment: a neutral foreground hatch over the asset-coloured current
 *  bar. Hue stays the asset's identity; the hatch is only the target marker. */
function TargetHatchBar({ x, y, width, height, payload }: BarShapeProps) {
  const row = payload as { slug?: string } | undefined;
  const color = "var(--color-foreground)";
  const id = `hatch-${row?.slug ?? "class"}`;
  if (!(width > 0) || !(height > 0)) return <g />;
  const step = 5;
  const lines: React.ReactNode[] = [];
  for (let offset = -height; offset < width + height; offset += step) {
    lines.push(
      <line
        key={offset}
        x1={x + offset}
        y1={y + height}
        x2={x + offset + height}
        y2={y}
        stroke={color}
        strokeWidth={1}
        opacity={0.35}
      />,
    );
  }
  return (
    <g pointerEvents="none">
      <clipPath id={id}>
        <rect x={x} y={y} width={width} height={height} />
      </clipPath>
      <rect x={x} y={y} width={width} height={height} fill={color} fillOpacity={0.06} />
      <g clipPath={`url(#${id})`}>{lines}</g>
    </g>
  );
}

function AllocationMeter({
  slices,
  target,
}: {
  slices: { bucket: Bucket; share: number }[];
  target: { bucket: Bucket; share: number }[];
}) {
  const actualOf = (bucket: Bucket) => slices.find((s) => s.bucket === bucket)?.share ?? 0;
  const targetOf = (bucket: Bucket) => target.find((s) => s.bucket === bucket)?.share ?? 0;
  const buckets = BUCKETS.filter((bucket) => actualOf(bucket) > 0 || targetOf(bucket) > 0);
  const normalized = (value: (bucket: Bucket) => number) => {
    const total = buckets.reduce((sum, bucket) => sum + Math.max(0, value(bucket)), 0);
    return (bucket: Bucket) => (total > 0 ? (Math.max(0, value(bucket)) / total) * 100 : 0);
  };
  const actualPct = normalized(actualOf);
  const targetPct = normalized(targetOf);
  // Darker bar fills so the light foreground hatch stays clearly visible.
  const statusOf = (actual: number, goal: number) => {
    const gap = (actual - goal) * 100;
    const onTarget = Math.abs(gap) < 10;
    return onTarget
      ? { tone: "text-success", fill: "#2e7d5b", label: "On target" }
      : gap > 0
        ? { tone: "text-danger", fill: "#9c3b38", label: "Over" }
        : { tone: "text-risk-moderate", fill: "#8f6b1f", label: "Under" };
  };
  // Rows are asset classes; the target hatch overlays the solid status bar.
  const rows = buckets.map((bucket) => ({
    bucket,
    slug: BUCKET_SLUG[bucket],
    current: Math.round(actualPct(bucket) * 10) / 10,
    target: Math.round(targetPct(bucket) * 10) / 10,
    statusFill: statusOf(actualOf(bucket), targetOf(bucket)).fill,
  }));
  const reduceMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return (
    <div className="flex flex-col gap-4">
      <ChartContainer config={ALLOCATION_CHART_CONFIG}>
        <BarChart accessibilityLayer data={rows} barGap={-40} barCategoryGap="22%">
          <XAxis dataKey="bucket" hide />
          <ChartTooltip content={<ChartTooltipContent />} cursor={false} defaultIndex={1} />
          <Bar
            dataKey="current"
            barSize={40}
            radius={[4, 4, 0, 0]}
            isAnimationActive={!reduceMotion}
            animationDuration={450}
          >
            {rows.map((row) => (
              <Cell key={row.bucket} fill={row.statusFill} />
            ))}
          </Bar>
          <Bar
            dataKey="target"
            barSize={40}
            shape={TargetHatchBar}
            isAnimationActive={!reduceMotion}
            animationDuration={450}
          />
        </BarChart>
      </ChartContainer>
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_4.25rem] items-center gap-x-2 text-xs text-muted-foreground">
          <span>Asset class</span>
          <span className="text-right">Current</span>
          <span className="text-right">Target</span>
          <span className="text-right">Status</span>
        </div>
        {buckets.map((bucket) => {
          const actual = actualOf(bucket);
          const goal = targetOf(bucket);
          const status = statusOf(actual, goal);
          return (
            <div
              key={bucket}
              className="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_4.25rem] items-center gap-x-2 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: status.fill }} />
                <span className="truncate">{bucket}</span>
              </span>
              <span className={`text-right font-sans tabular-nums ${status.tone}`}>{pct(actual)}</span>
              <span className="text-right font-sans tabular-nums text-muted-foreground">{pct(goal)}</span>
              <span className={`text-right font-medium ${status.tone}`}>{status.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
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
  onOpenClassification,
  onSwap,
}: {
  /** Home's last portfolio (fresh, or restored from the device cache). */
  snapshot: InsightSnapshot | null;
  /** Empty state: the portfolio needs Home to load it first. */
  onGoHome: () => void;
  onOpenClassification: () => void;
  /** Rebalance via the existing Swap flow, optionally with a token pair. */
  onSwap: (intent?: { sell?: string; buy?: string }) => void;
}) {
  const coins = snapshot?.coins ?? EMPTY_COINS;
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
  const { legs, cashUsd } = useMemo(() => {
    const list: HistoryLeg[] = coins.map((c) => {
      const units = Number(c.raw) / 10 ** c.decimals;
      return { id: historyAsset(c), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
    });
    const coinsUsd = list.reduce((sum, l) => sum + l.valueUsd, 0);
    const cashUsd = Math.max(0, total / (currency === "USD" ? 1 : idrPerUsd) - coinsUsd);
    if (cashUsd > 0) list.push({ id: null, units: 0, valueUsd: cashUsd });
    return { legs: list, cashUsd };
  }, [coins, currency, idrPerUsd, total]);

  // Forecast: the real leg fills REAL_SHARE of the time axis and the yellow
  // projection continues from the current total to the end of the horizon.
  // Real months = share/(1-share) so the split lands on the requested share;
  // young portfolios simply have less history and the forecast fills more.
  const [horizon, setHorizon] = useState<Horizon>("1Y");
  const [real, setReal] = useState<HistoryPoint[] | null>(null);
  const [classHistories, setClassHistories] = useState<Partial<Record<StandardKey, HistoryPoint[]>> | null>(null);
  const months = HORIZON_MONTHS[horizon];
  const share = REAL_SHARE[horizon];
  const standards = useMemo(() => coins.map((coin) => ({
    coin,
    standard: classifyStandard({ ...coin, marketCapUsd: coin.market?.marketCapUsd, stale: coin.market?.stale }),
    valueUsd: coin.priceUsd === undefined ? null : Number(coin.raw) / 10 ** coin.decimals * coin.priceUsd,
  })), [coins]);
  useEffect(() => {
    let alive = true;
    setReal(null);
    setClassHistories(null);
    const days = (months * share) / (1 - share) * 30.44;
    const ids = [...new Set(legs.map((l) => l.id).filter((id): id is string => id !== null))];
    if (ids.length === 0) {
      setReal([]);
      setClassHistories({});
      return;
    }
    Promise.all(ids.map(async (id) => [id, await getPriceHistoryDays(id, days)] as const)).then((pairs) => {
      if (!alive) return;
      const series = new Map(pairs.filter((p): p is [string, [number, number][]] => p[1] !== null));
      setReal(buildHistorySeries(legs, series));
      // Per-class series: classes without a benchmark derive their own
      // history-implied drift and volatility from their own holdings.
      const byClass = new Map<StandardKey, HistoryLeg[]>();
      standards.forEach((a, i) => {
        if (!a.standard || i >= legs.length) return;
        const list = byClass.get(a.standard) ?? [];
        list.push(legs[i]);
        byClass.set(a.standard, list);
      });
      const next: Partial<Record<StandardKey, HistoryPoint[]>> = {};
      for (const [key, classLegs] of byClass) next[key] = buildHistorySeries(classLegs, series);
      setClassHistories(next);
    });
    return () => {
      alive = false;
    };
  }, [horizon, legs, months, share, standards]);

  // Per-class model: benchmark where loaded, history-implied for the rest.
  // Portfolio return is the allocation-weighted class return.
  // Unclassified / unpriced coins (airdrop noise) are ignored by the model —
  // they still show in the backcast chart and allocation, never block the UI.
  const positions = useMemo(() => {
    const totalUsd = total / (currency === "USD" ? 1 : idrPerUsd);
    if (totalUsd <= 0) return null;
    const classified = standards.filter((a) => a.standard !== null && a.valueUsd !== null);
    const classifiedUsd = classified.reduce((sum, a) => sum + (a.valueUsd ?? 0), 0);
    const consideredUsd = classifiedUsd + cashUsd;
    if (consideredUsd <= 0) return null;
    return [
      ...classified.map((a) => ({ key: a.standard!, weight: (a.valueUsd ?? 0) / consideredUsd })),
      { key: "cash" as const, weight: cashUsd / consideredUsd },
    ];
  }, [standards, total, currency, idrPerUsd, cashUsd]);
  const resolvedClasses = useMemo(
    () => (positions ? resolveClassModels(positions, classHistories ?? {}) : null),
    [positions, classHistories],
  );
  const model = useMemo(
    () => portfolioModelFromClasses(resolvedClasses, real),
    [resolvedClasses, real],
  );
  const modelSource: "benchmark" | "history" | null = resolvedClasses
    ? resolvedClasses.some((c) => c.source === "history") ? "history" : "benchmark"
    : null;
  const missingHistoryClasses = useMemo(() => {
    if (!positions || !classHistories) return [] as StandardKey[];
    const keys = new Set<StandardKey>();
    for (const p of positions) {
      if (p.weight <= 0) continue;
      const standard = ASSET_STANDARDS[p.key];
      if (standard.annualReturn === null && !historyModelFromSeries(classHistories[p.key] ?? [])) keys.add(p.key);
    }
    return [...keys];
  }, [positions, classHistories]);
  const modelStatus = model
    ? null
    : real === null || classHistories === null
      ? "Loading simulation"
      : missingHistoryClasses.length > 0
        ? `Not enough price history (needs 30+ days): ${missingHistoryClasses.map((k) => ASSET_STANDARDS[k].label).join(", ")}`
        : "Forecast unavailable";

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

  const classRows = standards.filter((a) => a.standard !== null);
  const riskPreset = classRows.length > 0
    ? Math.max(1, ...classRows.map((a) => ASSET_STANDARDS[a.standard!].risk)) : null;

  // Risk level (1–10) is a user-set preference: IndexedDB pref, same store the
  // other wallet preferences use. The level picks the target allocation.
  const [level, setLevel] = useState(DEFAULT_LEVEL);
  const [showRisk, setShowRisk] = useState(false);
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
  const riskGap = riskPreset === null ? 0 : Math.max(0, Math.round(riskPreset - level));
  const mismatch = riskGap > 0 ? { gap: riskGap, severe: riskGap >= 3 } : null;

  // Largest held token in a bucket, preferring a Solana leg so Swap can trade it.
  const coinInBucket = (bucket: Bucket): Coin | null => {
    let best: { coin: Coin; value: number } | null = null;
    for (const c of coins) {
      if (c.priceUsd === undefined || bucketOf(c) !== bucket) continue;
      const value = (Number(c.raw) / 10 ** c.decimals) * c.priceUsd;
      if (!Number.isFinite(value) || value <= 0) continue;
      if (!best || value > best.value) best = { coin: c, value };
    }
    return best?.coin ?? null;
  };
  const symbolInBucket = (bucket: Bucket) => {
    const coin = coinInBucket(bucket);
    if (coin?.symbol) return coin.symbol.toUpperCase();
    return BUCKET_TARGET[bucket];
  };
  const rebalanceSwap = (bucket: Bucket) => {
    const action = actions.find((a) => a.bucket === bucket);
    if (!action) return onSwap();
    const add = [...actions].filter((a) => a.delta < 0).sort((a, b) => a.delta - b.delta)[0];
    const trim = [...actions].filter((a) => a.delta > 0).sort((a, b) => b.delta - a.delta)[0];
    const sellBucket = action.delta > 0 ? bucket : trim?.bucket;
    const buyBucket = action.delta > 0 ? add?.bucket : bucket;
    if (!sellBucket || !buyBucket) return onSwap();
    onSwap({ sell: symbolInBucket(sellBucket), buy: symbolInBucket(buyBucket) });
  };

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
  // Both simulations share historical shocks. Contributions stay in the drawer.
  const [simulationStart] = useState(() => Date.now());
  const simulation = useMemo(() => simulateClassModel({
    model, total, monthly: 0, months, start: simulationStart,
  }), [model, total, months, simulationStart]);
  const contributionSimulation = useMemo(() => simulateClassModel({
    model, total, monthly: perMonth, months: projectionMonths, start: simulationStart,
  }), [model, total, perMonth, projectionMonths, simulationStart]);
  const toUsd = currency === "USD" ? 1 : idrPerUsd;
  const forecast = simulation?.path.map((p) => ({ ...p, value: p.value / toUsd })) ?? [];
  const forecastBand = simulation?.band.map((p) => ({ ...p, low: p.low / toUsd, high: p.high / toUsd }));
  const scenario = contributionSimulation?.path.map((p) => ({ ...p, value: p.value / toUsd })) ?? [];
  const scenarioBand = contributionSimulation?.band.map((p) => ({ ...p, low: p.low / toUsd, high: p.high / toUsd }));
  // Headline forecast: the simulated median path's end value vs today.
  const forecastFinal = simulation ? simulation.path[simulation.path.length - 1].value : null;
  const forecastChange = forecastFinal === null ? null : forecastFinal - total;
  const forecastPct = forecastFinal === null || total <= 0 ? null : forecastFinal / total - 1;
  const forecastTone = forecastPct === null || Math.abs(forecastPct) < 0.0005
    ? "text-muted-foreground"
    : forecastPct > 0 ? "text-success" : "text-danger";
  const forecastDirection = forecastPct === null || Math.abs(forecastPct) < 0.0005
    ? "stable"
    : forecastPct > 0 ? "plus" : "minus";
  // Geometric (median) growth: simulate subtracts volatility²/2, so the
  // constant-growth projection uses the same expected log drift.
  const growthRate = model ? Math.expm1(Math.log1p(model.annualReturn) - (model.volatility ** 2) / 2) : 0;
  const projectionResult = projectValue({
    total,
    monthly: perMonth,
    years: projectionMonths / 12,
    annualReturn: growthRate,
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

  // Nothing to show yet: no snapshot at all (first visit on this device before
  // Home ever loaded), or Home's first paint still loading with a zero total.
  // Skeleton blocks hold the layout instead of a sentence that looks like an
  // answer; Home publishes on first paint and the finished read is cached, so
  // later visits paint real numbers.
  if (snapshot === null || (!snapshot.complete && !snapshot.settled && total <= 0)) {
    return (
      <SkeletonStatus label="Loading your portfolio" className="flex flex-1 flex-col">
        <InsightHead icon={ProfileIcon} label={activeProfile.label} level={level} />
        <Section>
          <SectionTitle>Forecast</SectionTitle>
          <SectionHead className="flex flex-col gap-3 pt-0">
            <SkeletonBlock className="h-40" />
            <SkeletonBlock className="h-3 w-2/3" />
          </SectionHead>
        </Section>
        <Section>
          <SectionTitle>Allocation</SectionTitle>
          <SectionHead className="flex flex-col gap-3 pt-0">
            <SkeletonBlock className="h-32" />
            <SkeletonBlock className="h-3 w-1/2" />
          </SectionHead>
        </Section>
      </SkeletonStatus>
    );
  }

  if (total <= 0) {
    return (
      <div className="flex flex-1 flex-col">
        <InsightHead icon={ProfileIcon} label={activeProfile.label} level={level} />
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
        icon={ProfileIcon}
        label={activeProfile.label}
        level={level}
        warning={mismatch}
        onPress={() => setShowRisk(true)}
        actions={
          <div className="flex flex-row items-center gap-2">
            <IconButton
              label="Asset classification standards"
              icon={<Info size={16} className="text-foreground" />}
              onPress={onOpenClassification}
            />
            <IconButton
              label="Projection"
              icon={<ChartLine size={16} className="text-foreground" />}
              onPress={() => {
                setProjectionStep("input");
                setProjectionHorizon(horizon);
                setShowProjection(true);
              }}
            />
          </div>
        }
      />

      <Section className="border-t-0">
        <SectionTitle>Forecast</SectionTitle>
      <SectionHead className="flex flex-col gap-4 pt-0">
          {model && forecastFinal !== null && forecastChange !== null && forecastPct !== null ? (
            <div className="flex flex-col gap-1">
              <span className="font-sans text-2xl text-foreground">{formatAmount(forecastFinal, currency)}</span>
              <span className={`font-sans text-sm ${forecastTone}`}>
                {forecastDirection === "stable"
                  ? "Stable · 0%"
                  : `${forecastDirection === "plus" ? "+" : "−"}${formatAmount(Math.abs(forecastChange), currency)} (${forecastDirection === "plus" ? "+" : "−"}${formatFixed(Math.abs(forecastPct) * 100, 1)}%)`}
              </span>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground" role="status">{modelStatus}</p>
          )}
          <div className="flex flex-row items-center justify-between gap-2">
            <HorizonTabs value={horizon} onChange={setHorizon} />
            <InfoPopover label="About this simulation">
                {modelSource === "history" ? (
                  <>
                    <p>A held class has no benchmark, so its volatility comes from its own holdings&apos; backcast series (daily returns over the fetched price history, up to 365 days, minimum 30 daily returns, capped at 150%/yr). Its median growth is assumed flat: research does not establish a validated long-run class return, so recent price action is not extrapolated into growth or decline. Benchmark-supported classes keep their benchmark parameters; portfolio volatility uses the whole backcast series.</p>
                    <p>One of 256 illustrative lognormal paths. Shading shows simulated pointwise P10–P90, not a guaranteed range. Outcomes can fall outside it. Fees, taxes, inflation, FX changes and structural failures are excluded. Lognormal shocks simplify historical tail behavior.</p>
                  </>
                ) : (
                  <>
                    <p>One of 256 illustrative lognormal paths. Supported classes use historical annual benchmark mean and volatility from NYU Stern, 1972–2025. Shading shows simulated pointwise P10–P90, not the empirical ranges in the research table or a guaranteed range. Outcomes can fall outside it.</p>
                    <p>{model ? `Portfolio growth assumption: ${pct(model.annualReturn)} per year. ` : "A supported benchmark is required for every holding. "}The historical benchmark mean is not a return forecast. Unsupported classes do not receive invented return parameters. Risk preference does not change them.</p>
                    <p>The green line values today&apos;s holdings at historical prices; it is not your past balance. Fees, taxes, inflation, FX changes and structural failures are excluded. Supported benchmark dependencies use their aligned annual observations. Lognormal shocks still simplify historical tail behavior.</p>
                  </>
                )}
            </InfoPopover>
          </div>
          {/* Full-bleed plot: no card, edge to edge inside the section rail. */}
          <div className="-mx-6">
            <Chart points={real} rangeKey={horizon} currency={currency} rates={rates} forecast={forecast} forecastBand={forecastBand} historyLabel="History" plotClass="h-48" />
          </div>
          <div className="flex flex-row flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
            <span className="flex flex-row items-center gap-2">
              <span className="h-2 w-2 rounded-sm bg-accent" />
              History
            </span>
            <span className="flex flex-row items-center gap-2">
              <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: FORECAST_COLOR }} />
              Forecast · range
            </span>
          </div>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Allocation</SectionTitle>
        <SectionHead className="pt-0">
          <Card className="flex flex-col gap-4 p-4">
            <AllocationMeter slices={buckets} target={targetSlices} />
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Rebalance</SectionTitle>
        <SectionHead className="flex flex-col gap-4 pt-0">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              {actions.length > 0 ? (
                <>
                  <ArrowDownUp size={16} className="text-accent" aria-hidden />
                  {actions.length} moves to {activeProfile.label}
                </>
              ) : (
                <>
                  <Check size={16} className="text-success" aria-hidden />
                  On target
                </>
              )}
            </span>
            <UIButton title="Swap" icon={<ArrowDownUp size={16} />} variant="outline" onPress={onSwap} />
          </div>
          {actions.length > 0 && (
            <Card className="overflow-hidden p-0">
              {actions.map(({ bucket, current, target, delta }) => (
                <ListRow
                  key={bucket}
                  onPress={() => rebalanceSwap(bucket)}
                  accessibilityLabel={`Swap to rebalance ${bucket}: ${current.toFixed(0)}% to ${target}%`}
                >
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: BUCKET_FILL[bucket] }} />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">{bucket}</span>
                  <span className="shrink-0 font-sans text-xs tabular-nums text-muted-foreground">
                    {current.toFixed(0)}% <span className="text-label">→</span> {target}%
                  </span>
                  <span className={`shrink-0 rounded-md px-2 py-1 text-xs ${delta > 0 ? "bg-danger/10 text-danger" : "bg-secondary text-success"}`}>
                    {delta > 0 ? "Trim" : "Add"} {Math.abs(delta).toFixed(0)}pt
                  </span>
                </ListRow>
              ))}
            </Card>
          )}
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
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-4 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-foreground">Your mix</span>
              <span className="font-sans text-xs text-muted-foreground">target</span>
            </div>
            <AllocationMeter slices={buckets} target={targetSlices} />
          </Card>
          {mismatch && (
            <p className="text-xs leading-5 text-muted-foreground">
              Holdings preset is {riskPreset}/10, {riskGap} points above this profile.
            </p>
          )}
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
              {modelSource === "history"
                ? `Uses ${pct(model!.annualReturn)} history-implied annual growth assumption.`
                : `Uses ${model ? pct(model.annualReturn) : "an unavailable"} class-based annual growth assumption.`}
            </p>
            <UIButton title="Done" className="w-full" onPress={() => setProjectionStep("result")} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <HorizonTabs value={projectionHorizon} onChange={setProjectionHorizon} />
            <div className="-mx-6">
              <Chart points={real} rangeKey={projectionHorizon} currency={currency} rates={rates} forecast={scenario} forecastBand={scenarioBand} historyLabel="History" plotClass="h-40" />
            </div>
            <div className="flex flex-row flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <span className="flex flex-row items-center gap-2">
                <span className="h-2 w-2 rounded-sm bg-accent" />
                History
              </span>
              <span className="flex flex-row items-center gap-2">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: FORECAST_COLOR }} />
                Forecast · range
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Balance under growth assumption</span>
              <span className="font-sans text-2xl text-foreground">{model ? formatAmount(projectionResult.future, currency) : "Unavailable"}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{contributionSimulation ? "Monthly contributions included" : "Return evidence incomplete"}</span>
              <InfoPopover label="About contributions">
                <p>The line is one illustrative simulation path. Shading is the simulated P10–P90 range. The balance is a separate constant-growth calculation, not the line's final value.</p>
                <p>Contributions arrive at month end. Fees, taxes, inflation and changing allocations are excluded.</p>
              </InfoPopover>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
