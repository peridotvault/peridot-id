import { useEffect, useMemo, useRef, useState } from "react";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { SectionTitle } from "../../shared/components/ui/SectionTitle";
import { Card } from "../../shared/components/ui/Card";
import { Label } from "../../shared/components/ui/Label";
import { NumberField } from "../../shared/components/ui/NumberField";
import { Pressable } from "../../shared/components/ui/Pressable";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { UIButton } from "../../shared/components/ui/UIButton";
import { formatAmount, formatFixed, type Currency } from "../../shared/data/currency";
import { Chart, FORECAST_COLOR } from "../../shared/components/ui/Sparkline";
import { buildHistorySeries, getPriceHistoryDays, type HistoryLeg, type HistoryPoint } from "../../shared/data/market";
import { parseAmountInput } from "../../shared/data/numberInput";
import { readPref, removePref, writePref } from "../../shared/data/db";
import { historyId, type Coin, type InsightSnapshot } from "../../feat/chain/utils/coins";
import {
  BUCKETS,
  bucketOf,
  HORIZON_MONTHS,
  HORIZONS,
  PROFILES,
  profileOf,
  projectionPoints,
  projectValue,
  REAL_SHARE,
  type Bucket,
  type Horizon,
  type ProfileKey,
} from "../../feat/chain/utils/insight";

const QUESTIONS = [
  { q: "Your portfolio drops 20% in a month. What do you do?", options: ["Sell to limit the loss", "Hold and wait", "Buy more"] },
  { q: "How long can this money stay invested?", options: ["Under 1 year", "1–3 years", "Over 3 years"] },
  { q: "What should this portfolio do?", options: ["Protect value", "Balanced growth", "Maximum growth"] },
] as const;

const RISK_PREF_KEY = "pid:insight:risk";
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

/** Donut of bucket shares. SVG strokes (not a conic-gradient div) so the
 *  geometry is exact and nothing needs a pill radius. Hovering a slice widens
 *  it, dims the rest, and floats the same value card Sparkline shows. */
function AllocationChart({
  slices,
  currency,
}: {
  slices: { bucket: Bucket; value: number; share: number }[];
  currency: Currency;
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
          <span className="text-xs text-muted-foreground">Allocation</span>
        </div>
        {hover && hovered && (
          <div
            className={`pointer-events-none absolute z-10 -translate-y-full whitespace-nowrap rounded-md border border-border bg-elevated px-2 py-1 shadow-lg ${
              hover.flip ? "-translate-x-full" : ""
            }`}
            style={{ left: hover.x, top: hover.y - 8 }}
          >
            <span className="block text-xs text-muted-foreground">{hover.bucket}</span>
            <span className="font-mono text-xs text-foreground">
              {pct(hovered.share)} · {formatAmount(hovered.value, currency)}
            </span>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3">
        {slices.map(({ bucket, value, share }) => (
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
            <span className="font-mono text-xs text-muted-foreground">
              {formatAmount(value, currency)} · {pct(share)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Insight({
  onDone,
  snapshot,
}: {
  onDone: () => void;
  /** Home's loaded portfolio; null only before Home has painted. */
  snapshot: InsightSnapshot | null;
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
      return { id: historyId(c.key), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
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

  // Risk: HHI over the buckets (fiat cash included, it is real exposure).
  const hhi = buckets.reduce((sum, b) => sum + b.share ** 2, 0);
  const riskLevel = total <= 0 ? "—" : hhi < 0.3 ? "Low" : hhi < 0.55 ? "Moderate" : "High";
  const effectiveAssets = hhi > 0 ? 1 / hhi : 0;

  // Risk profile: three local questions, no backend. IndexedDB pref, same
  // store the other wallet preferences use.
  const [answers, setAnswers] = useState<number[]>([]);
  const [profile, setProfile] = useState<{ key: ProfileKey; score: number } | null>(null);
  useEffect(() => {
    readPref<{ answers: number[] }>(RISK_PREF_KEY).then((stored) => {
      const a = stored?.answers;
      if (!Array.isArray(a) || a.length !== QUESTIONS.length) return;
      setAnswers(a);
      setProfile({ key: profileOf(a.reduce((s, n) => s + n, 0)), score: a.reduce((s, n) => s + n, 0) });
    });
  }, []);
  const answer = (question: number, option: number) => {
    const next = [...answers];
    next[question] = option;
    setAnswers(next);
    if (next.filter((n) => n !== undefined).length < QUESTIONS.length) return;
    const score = next.reduce((s, n) => s + n, 0);
    setProfile({ key: profileOf(score), score });
    void writePref(RISK_PREF_KEY, { answers: next });
  };
  const activeProfile = profile ? PROFILES[profile.key] : PROFILES.balanced;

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

  const insights = useMemo(() => {
    const lines: string[] = [];
    const cryptoShare = shareOf("Crypto");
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
    const key = profile?.key ?? "balanced";
    if (key === "conservative" && cryptoShare > 0.5) {
      lines.push("Crypto is over half of a conservative profile; consider moving toward stablecoins.");
    }
    if (key === "aggressive" && cryptoShare < 0.25) {
      lines.push("Crypto is a small slice for an aggressive profile; growth leans on the other buckets.");
    }
    if (lines.length === 0) lines.push("Allocation is in line with the profile — no single asset dominates.");
    return lines;
  }, [coins.length, profile?.key, top, topShare, total, buckets]);

  if (total <= 0) {
    return (
      <div className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="pb-0">
            <PushHeader onBack={onDone} title="Insight" subtitle="Forecast, allocation and risk." />
          </SectionHead>
        </Section>
        <Section>
          <SectionHead>
            <Card className="p-4">
              <p className="text-sm text-muted-foreground">
                {snapshot === null
                  ? "Loading your portfolio…"
                  : "Nothing to analyse yet — fund the smart account or add a source on Home, then come back."}
              </p>
            </Card>
          </SectionHead>
        </Section>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-0">
          <PushHeader onBack={onDone} title="Insight" subtitle="Forecast, allocation and risk." />
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>Portfolio forecast</SectionTitle>
          <Card className="flex flex-col gap-4 p-4">
            <div className="flex flex-row items-center justify-between gap-2">
              <div className="flex flex-row gap-2">
                {HORIZONS.map((h) => (
                  <Pressable
                    key={h}
                    onPress={() => setHorizon(h)}
                    accessibilityLabel={h}
                    accessibilityState={{ selected: horizon === h }}
                  >
                    <span
                      className={`rounded-md px-2 py-1 text-xs font-medium ${
                        horizon === h ? "bg-elevated text-foreground" : "text-muted-foreground hover:bg-hover"
                      }`}
                    >
                      {h}
                    </span>
                  </Pressable>
                ))}
              </div>
              <span
                className="font-mono text-xs font-medium"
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

          <UIButton
            title="Projection"
            className="w-full"
            onPress={() => {
              setProjectionStep("input");
              setProjectionHorizon(horizon);
              setShowProjection(true);
            }}
          />
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>Asset allocation</SectionTitle>
          <Card className="flex flex-col gap-4 p-4">
            <AllocationChart slices={buckets} currency={currency} />
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>Portfolio risk</SectionTitle>
          <Card className="grid grid-cols-3 gap-4 p-4">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Risk level</span>
              <span className="text-sm font-semibold text-foreground">{riskLevel}</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Top asset</span>
              <span className="text-sm font-semibold text-foreground">
                {top ? `${top.coin.symbol ?? top.coin.name} ${pct(topShare)}` : "—"}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Effective assets</span>
              <span className="text-sm font-semibold text-foreground">{formatFixed(effectiveAssets, 1)}</span>
            </div>
          </Card>
          <p className="text-xs text-muted-foreground">
            Risk level comes from concentration: high when a few buckets dominate the balance.
          </p>
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>Risk profile</SectionTitle>
          <Card className="flex flex-col gap-4 p-4">
            {profile ? (
              <>
                <div className="flex flex-row items-baseline justify-between gap-3">
                  <span className="text-sm text-foreground">{PROFILES[profile.key].label}</span>
                  <span className="font-mono text-xs text-muted-foreground">score {profile.score}/6</span>
                </div>
                <Pressable
                  onPress={() => {
                    setProfile(null);
                    setAnswers([]);
                    void removePref(RISK_PREF_KEY);
                  }}
                  accessibilityLabel="Retake the risk assessment"
                >
                  <span className="self-start text-sm text-muted-foreground hover:text-foreground">Retake</span>
                </Pressable>
              </>
            ) : (
              <>
                <span className="text-sm text-muted-foreground">
                  Not assessed yet — answer three questions to get a profile and projections that match it.
                </span>
                {QUESTIONS.map((question, qi) => (
                  <div key={question.q} className="flex flex-col gap-2">
                    <Label>{question.q}</Label>
                    <div className="flex flex-row flex-wrap gap-2">
                      {question.options.map((option, oi) => (
                        <Pressable
                          key={option}
                          onPress={() => answer(qi, oi)}
                          accessibilityLabel={option}
                          accessibilityState={{ selected: answers[qi] === oi }}
                        >
                          <span
                            className={`rounded-md border border-border px-3 py-2 text-xs ${
                              answers[qi] === oi ? "bg-elevated text-foreground" : "text-muted-foreground hover:bg-hover"
                            }`}
                          >
                            {option}
                          </span>
                        </Pressable>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>Suggestions</SectionTitle>
          <Card className="flex flex-col gap-3 p-4">
            {BUCKETS.map((bucket) => {
              const current = shareOf(bucket) * 100;
              const target = activeProfile.target[bucket];
              const delta = current - target;
              return (
                <div key={bucket} className="flex flex-row items-baseline justify-between gap-3">
                  <span className="text-sm text-foreground">{bucket}</span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {current.toFixed(0)}% → {target}%
                  </span>
                  <span className={`font-mono text-xs ${Math.abs(delta) < 5 ? "text-muted-foreground" : delta > 0 ? "text-danger" : "text-success"}`}>
                    {Math.abs(delta) < 5 ? "on target" : `${delta > 0 ? "trim" : "add"} ${Math.abs(delta).toFixed(0)}pt`}
                  </span>
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">
              Target follows the {activeProfile.label.toLowerCase()} profile{profile ? "" : " (default — assess above to change it)"}.
            </p>
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <SectionTitle>AI insights</SectionTitle>
          <Card className="flex flex-col gap-3 p-4">
            {insights.map((line) => (
              <p key={line} className="text-sm leading-5 text-foreground">
                {line}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">Generated from your balances and allocation — no external model.</p>
          </Card>
        </SectionHead>
      </Section>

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
            <div className="flex flex-row gap-2">
              {HORIZONS.map((h) => (
                <Pressable
                  key={h}
                  onPress={() => setProjectionHorizon(h)}
                  accessibilityLabel={h}
                  accessibilityState={{ selected: projectionHorizon === h }}
                >
                  <span
                    className={`rounded-md px-2 py-1 text-xs font-medium ${
                      projectionHorizon === h ? "bg-elevated text-foreground" : "text-muted-foreground hover:bg-hover"
                    }`}
                  >
                    {h}
                  </span>
                </Pressable>
              ))}
            </div>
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
              <span className="font-mono text-2xl text-foreground">{formatAmount(projectionResult.future, currency)}</span>
            </div>
            <AllocationChart
              slices={buckets.map((b) => ({
                bucket: b.bucket,
                value: projectionResult.future * b.share,
                share: b.share,
              }))}
              currency={currency}
            />
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
