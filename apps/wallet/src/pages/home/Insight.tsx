import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconButton } from "../../shared/components/ui/IconButton";
import { ArrowDownUp, Banknote, Bird, Bot, Cat, ChartLine, Check, ChevronRight, Info, Plus, Rabbit, X } from "../../shared/components/icons";
import { SkeletonBlock, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { Card } from "../../shared/components/ui/Card";
import { ListRow } from "../../shared/components/ui/ListRow";
import { Label } from "../../shared/components/ui/Label";
import { NumberField } from "../../shared/components/ui/NumberField";
import { TextField } from "../../shared/components/ui/TextField";
import { Pressable } from "../../shared/components/ui/Pressable";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { UIButton } from "../../shared/components/ui/UIButton";
import { toast } from "../../shared/components/ui/Toast";
import { usePeridot } from "../../shared/app/AppContext";
import { formatAmount, formatFixed, type Currency } from "../../shared/data/currency";
import { Chart, FORECAST_COLOR } from "../../shared/components/ui/Sparkline";
import { buildHistorySeries, getPriceHistoryDays, type HistoryLeg, type HistoryPoint } from "../../shared/data/market";
import { formatAmountInput, parseAmountInput } from "../../shared/data/numberInput";
import { readPref, writePref } from "../../shared/data/db";
import { contractOf, historyAsset, portfolioStatus, SOL_COIN_KEY, type Coin, type InsightSnapshot } from "../../feat/chain/utils/coins";
import { useClassificationCatalog } from "../../feat/chain/hooks/useClassificationCatalog";
import { CoinIcon } from "../../feat/chain/components/CoinHoldings";
import { BuyDrawer } from "../../feat/chain/components/BuyDrawer";
import { getCachedChains } from "../../shared/data/selectedChains";
import { EVM_NATIVE_TOKEN, SOL_MINT, SUPPORTED_EVM_SWAP_REFERENCES, USDC_MINT, USDT_MINT } from "../../shared/data/swap";
import { exploreDetail } from "../../shared/data/explore";
import { buildRebalancePlan, type RebalanceMove } from "../../feat/chain/utils/rebalance";
import { evmCommonTokens } from "../../feat/chain/utils/evmSwapTokens";
import { createLatestSave, type LatestSave } from "../../feat/chain/utils/latestSave";
import {
  BUCKETS,
  bucketOf,
  HORIZON_MONTHS,
  HORIZONS,
  PROFILES,
  profileOfLevel,
  profileScoreFromAssets,
  projectValue,
  REAL_SHARE,
  roundHalfStep,
  type Bucket,
  type Horizon,
} from "../../feat/chain/utils/insight";

import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import {
  ASSET_STANDARDS,
  classifyStandard,
  historyModelFromSeries,
  portfolioModelFromClasses,
  resolveClassModels,
  simulateClassModel,
  type StandardKey,
} from "../../feat/chain/utils/assetStandards";


const RISK_ASSETS_PREF_KEY = "pid:insight:risk-assets";
/** Fallback when no rated asset is selected. */
const DEFAULT_LEVEL = 6;
/** The level's animal: slow and safe → fast → predator. Lucide has no deer or
 *  tiger, so the ladder is rabbit → bird → cat. */
const PROFILE_ICONS = { conservative: Rabbit, balanced: Bird, aggressive: Cat } as const;
const DAY_MS = 86_400_000;
const EMPTY_COINS: Coin[] = [];

/** Target values are asset keys; legacy saved values used tickers. */
function normalizeTargetKey(candidates: RebalanceMove["buyCandidates"], value: string): string {
  return candidates.find((candidate) => candidate.key === value)?.key
    ?? candidates.find((candidate) => candidate.symbol.toUpperCase() === value.toUpperCase())?.key
    ?? value;
}

function mintOfCoinKey(key: string): string | null {
  if (key === SOL_COIN_KEY) return SOL_MINT;
  return contractOf(key);
}

interface SwapDrawerToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  image?: string;
  priceUsd?: number | null;
}

interface ResolvedEvmBuy {
  chainReference: string;
  address: string;
  decimals: number;
  symbol: string;
  name: string;
  image?: string;
  priceUsd?: number | null;
}

type DrawerTarget =
  | { kind: "solana"; sell: SwapDrawerToken; buy: SwapDrawerToken }
  | { kind: "evm"; chainReference: string; sellAddress: string; buy: ResolvedEvmBuy };

// CoinGecko no longer lists some bridged common tokens per EVM chain (e.g.
// Binance-Peg USDC on BSC under usd-coin). Fall back to the wallet's canonical
// common-token catalogue for these well-known CoinGecko ids.
const COMMON_EVM_FALLBACK_BY_ID: Record<string, string> = {
  "usd-coin": "USDC",
  tether: "USDT",
};

const EVM_NETWORK_REFERENCE: Record<string, string> = {
  ethereum: "1",
  "binance-smart-chain": "56",
  base: "8453",
  "arbitrum-one": "42161",
  "optimistic-ethereum": "10",
  "polygon-pos": "137",
};

function evmLegOfMint(mint: string): { chainReference: string; address: string } | null {
  const m = /^eip155:(\d+)(?::(0x[0-9a-fA-F]{40}))?$/.exec(mint);
  if (!m) return null;
  return { chainReference: m[1], address: (m[2] ?? EVM_NATIVE_TOKEN).toLowerCase() };
}

const pct = (share: number) => `${formatFixed(share * 100, 1)}%`;

interface RiskAsset {
  key: string;
  symbol: string;
  name: string;
  image?: string;
  risk: number | null;
  weightUsd: number;
}

/** Screen title row: profile chip opens the asset picker that sets the score. */
function InsightHead({
  icon: Icon,
  label,
  level,
  onPress,
  actions,
}: {
  icon: typeof Rabbit;
  label: string;
  level: number | null;
  onPress?: () => void;
  actions?: ReactNode;
}) {
  const content = (
    <span className="flex h-full items-center gap-2 px-3">
      <Icon size={16} className="text-accent" aria-hidden />
      <span>{label}</span>
      <span className="font-sans text-xs text-muted-foreground">{level === null ? "Unrated" : level.toFixed(1)}</span>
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
          <Card className="h-10 p-0">{title}</Card>
          {actions}
        </div>
      </SectionHead>
    </Section>
  );
}

/** Current vs target mix: one thin bar per asset class, with a marker at the
 *  target share. */
function AllocationMeter({
  slices,
  target,
}: {
  slices: { bucket: Bucket; share: number }[];
  target: { bucket: Bucket; share: number }[];
}) {
  const shareOf = (list: { bucket: Bucket; share: number }[], bucket: Bucket) =>
    list.find((s) => s.bucket === bucket)?.share ?? 0;
  return (
    <div className="flex flex-col gap-3">
      {BUCKETS.map((bucket) => {
        const actual = shareOf(slices, bucket);
        const goal = shareOf(target, bucket);
        if (actual <= 0 && goal <= 0) return null;
        return (
          <div key={bucket} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="truncate text-foreground">{bucket}</span>
              <span className="shrink-0 font-sans tabular-nums text-muted-foreground">
                <span className="text-foreground">{pct(actual)}</span>
                {" / "}
                {pct(goal)}
              </span>
            </div>
            <div className="relative h-1.5 w-full overflow-hidden rounded-sm bg-elevated" aria-hidden>
              <div className="h-full bg-accent" style={{ width: `${Math.min(100, Math.max(0, actual * 100))}%` }} />
              <div
                className="absolute top-0 h-full w-0.5 bg-foreground/70"
                style={{ left: `${Math.min(100, Math.max(0, goal * 100))}%` }}
              />
            </div>
          </div>
        );
      })}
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
  onRetry,
  onGoHome,
  onOpenClassification,
  onSwap,
  onOpenAiAssistants,
}: {
  /** Shell-owned portfolio snapshot (loads on its own, no Home visit needed). */
  snapshot: InsightSnapshot | null;
  /** Re-run the portfolio read after a failed/partial load. */
  onRetry: () => void;
  /** Empty state: nothing to analyse yet. */
  onGoHome: () => void;
  onOpenClassification: () => void;
  /** Rebalance: open the Swap screen (no preselected pair). */
  onSwap: () => void;
  /** Open Settings → AI assistants (MCP connect shortcut). */
  onOpenAiAssistants: () => void;
}) {
  const { peridot } = usePeridot();
  const peridotRef = useRef(peridot);
  peridotRef.current = peridot;
  const [saveError, setSaveError] = useState<string | null>(null);
  const riskSaveRef = useRef<LatestSave<number> | null>(null);
  const targetSaveRef = useRef<LatestSave<Partial<Record<Bucket, string[]>>> | null>(null);
  if (!riskSaveRef.current) {
    riskSaveRef.current = createLatestSave<number>({
      delayMs: 400,
      save: async (riskLevel) => {
        const res = await peridotRef.current.post("/v1/wallet/risk-profile", { riskLevel });
        if (res && typeof res === "object" && "ok" in res && !(res as { ok: boolean }).ok) {
          throw new Error("Risk profile save failed");
        }
      },
      onSuccess: () => setSaveError(null),
      onError: () => {
        setSaveError("Couldn't save your risk profile. Check your connection and try again.");
        toast.error("Couldn't save risk profile");
      },
    });
  }
  if (!targetSaveRef.current) {
    targetSaveRef.current = createLatestSave<Partial<Record<Bucket, string[]>>>({
      delayMs: 300,
      save: async (targets) => {
        const res = await peridotRef.current.post("/v1/wallet/rebalance", { targets });
        if (res && typeof res === "object" && "ok" in res && !(res as { ok: boolean }).ok) {
          throw new Error("Rebalance targets save failed");
        }
      },
      onSuccess: () => setSaveError(null),
      onError: () => {
        setSaveError("Couldn't save your rebalance targets. Check your connection and try again.");
        toast.error("Couldn't save rebalance targets");
      },
    });
  }
  useEffect(
    () => () => {
      // Push the last slider/target value; a flush while a save is in flight
      // still drains the latest pending value through the queue.
      void riskSaveRef.current?.flush();
      void targetSaveRef.current?.flush();
    },
    [],
  );
  const coins = snapshot?.coins ?? EMPTY_COINS;
  const total = snapshot?.total ?? 0;
  const currency = snapshot?.currency ?? "IDR";
  const rates = snapshot?.rates ?? null;
  const idrPerUsd = rates?.idrPerUsd ?? 16000;
  const catalog = useClassificationCatalog(coins);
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

  // Risk profile: each held asset carries its class risk preset, and the
  // user picks which assets count. The score is their balance-weighted mean.
  const riskAssets = useMemo<RiskAsset[]>(() => {
    const list: RiskAsset[] = standards.map(({ coin, standard, valueUsd }) => ({
      key: coin.key,
      symbol: coin.symbol || coin.name,
      name: coin.name,
      image: coin.image,
      risk: standard ? ASSET_STANDARDS[standard].risk : null,
      weightUsd: valueUsd ?? 0,
    }));
    if (cashUsd > 0) {
      list.push({
        key: "cash",
        symbol: "Cash",
        name: "Cash balance",
        risk: ASSET_STANDARDS.cash.risk,
        weightUsd: cashUsd,
      });
    }
    return list;
  }, [standards, cashUsd]);
  const [excludedAssets, setExcludedAssets] = useState<string[]>([]);
  const [assetsPrefLoaded, setAssetsPrefLoaded] = useState(false);
  const targetsCloudLoadedRef = useRef(false);
  const [showRisk, setShowRisk] = useState(false);
  const [showRebalance, setShowRebalance] = useState(false);
  const [swapDrawerMove, setSwapDrawerMove] = useState<RebalanceMove | null>(null);
  const [picker, setPicker] = useState<{ bucket: Bucket; index: number | null } | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerClass, setPickerClass] = useState<StandardKey | "all">("all");
  const [bucketTargets, setBucketTargets] = useState<Partial<Record<Bucket, string[]>>>({});
  useEffect(() => {
    readPref<Partial<Record<Bucket, string[]>>>("pid:rebalance:targets").then((stored) => {
      if (targetsCloudLoadedRef.current) return;
      if (stored && typeof stored === "object") setBucketTargets(stored);
    });
  }, []);
  useEffect(() => {
    let alive = true;
    peridot.get<{ targets?: Partial<Record<Bucket, string[]>> }>("/v1/wallet/rebalance")
      .then((res) => {
        if (!alive || !res.ok) return;
        const data = res.data as { targets?: Partial<Record<Bucket, string[]>> };
        targetsCloudLoadedRef.current = true;
        if (data.targets && typeof data.targets === "object") setBucketTargets(data.targets);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [peridot]);
  const saveTargets = (targets: Partial<Record<Bucket, string[]>>) => {
    targetSaveRef.current?.schedule(targets);
  };
  useEffect(() => {
    readPref<{ excluded?: string[] }>(RISK_ASSETS_PREF_KEY).then((stored) => {
      if (Array.isArray(stored?.excluded)) setExcludedAssets(stored.excluded.filter((k) => typeof k === "string"));
      setAssetsPrefLoaded(true);
    });
  }, []);
  const selectedRiskAssets = riskAssets.filter((a) => a.risk !== null && !excludedAssets.includes(a.key));
  const profileScore = profileScoreFromAssets(
    selectedRiskAssets.map((a) => ({ risk: a.risk, weight: a.weightUsd })),
  );
  const level = profileScore === null ? DEFAULT_LEVEL : roundHalfStep(profileScore);
  const displayLevel = profileScore === null ? null : level;
  const toggleRiskAsset = (key: string) => {
    const selected = !excludedAssets.includes(key);
    if (selected && selectedRiskAssets.length <= 1) return;
    const next = selected
      ? [...excludedAssets, key]
      : excludedAssets.filter((k) => k !== key);
    setExcludedAssets(next);
    void writePref(RISK_ASSETS_PREF_KEY, { excluded: next });
  };
  const activeProfile = PROFILES[profileOfLevel(level)];
  const ProfileIcon = PROFILE_ICONS[profileOfLevel(level)];
  const targetSlices = BUCKETS.map((bucket) => ({ bucket, share: activeProfile.target[bucket] / 100 }));

  const toUsd = currency === "USD" ? 1 : idrPerUsd;
  const rebalancePlan = useMemo(
    () => buildRebalancePlan({
      coins,
      totalUsd: total / toUsd,
      cashUsd,
      level,
      catalog: catalog.assets,
    }),
    [coins, total, toUsd, cashUsd, level, catalog.assets],
  );
  const candidatesByBucket = useMemo(() => {
    const map = new Map<Bucket, RebalanceMove["buyCandidates"]>();
    for (const move of rebalancePlan.moves) {
      if (!map.has(move.toBucket)) map.set(move.toBucket, move.buyCandidates);
    }
    return map;
  }, [rebalancePlan.moves]);
  const targetKeysFor = (bucket: Bucket): string[] => {
    const chosen = bucketTargets[bucket];
    const candidates = candidatesByBucket.get(bucket) ?? [];
    if (chosen && chosen.length > 0) {
      return [...new Set(chosen.map((value) => normalizeTargetKey(candidates, value)))];
    }
    return [...new Set(rebalancePlan.moves.filter((m) => m.toBucket === bucket).map((m) => m.buy.key))];
  };
  const rebalanceMoves = useMemo<RebalanceMove[]>(() => {
    const out: RebalanceMove[] = [];
    for (const move of rebalancePlan.moves) {
      const chosen = bucketTargets[move.toBucket];
      const keys = chosen && chosen.length > 0
        ? chosen.map((value) => normalizeTargetKey(move.buyCandidates, value))
        : [...new Set(rebalancePlan.moves.filter((m) => m.toBucket === move.toBucket).map((m) => m.buy.key))];
      const candidates = keys.map((key) =>
        move.buyCandidates.find((candidate) => candidate.key === key)
        ?? (move.buy.key === key ? move.buy : null));
      const buys = candidates.filter((candidate): candidate is RebalanceMove["buy"] => candidate !== null && candidate !== undefined);
      const list = buys.length > 0 ? buys : [move.buy];
      if (list.length === 1) {
        out.push({ ...move, buy: list[0] });
        continue;
      }
      const part = move.notionalUsd / list.length;
      list.forEach((buy, index) => {
        out.push({
          ...move,
          id: `${move.id}:${buy.key}:${index}`,
          buy,
          notionalUsd: part,
          sellAmount: part / move.sell.priceUsd,
        });
      });
    }
    return out;
  }, [rebalancePlan, bucketTargets]);
  const swapTokenChoices = useMemo<SwapDrawerToken[]>(() => {
    const byMint = new Map<string, SwapDrawerToken>();
    const add = (token: SwapDrawerToken) => {
      if (token.mint && !byMint.has(token.mint)) byMint.set(token.mint, token);
    };
    for (const coin of coins) {
      const leg = coin.holdings.find((h) => !h.mint.startsWith("eip155:") && (h.mint === "solana:SOL" || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(h.mint)));
      if (!leg) continue;
      add({
        mint: leg.mint === "solana:SOL" ? SOL_MINT : leg.mint,
        symbol: coin.symbol.toUpperCase(),
        name: coin.name,
        decimals: leg.decimals,
        image: coin.image,
        priceUsd: coin.priceUsd ?? null,
      });
    }
    add({ mint: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, priceUsd: rates?.solUsd ?? null });
    add({ mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6, priceUsd: rates?.usdcUsd ?? 1 });
    add({ mint: USDT_MINT, symbol: "USDT", name: "Tether USD", decimals: 6, priceUsd: 1 });
    return [...byMint.values()];
  }, [coins, rates?.solUsd, rates?.usdcUsd]);
  const [resolvedBuyTokens, setResolvedBuyTokens] = useState<Record<string, { solana?: SwapDrawerToken; evm?: ResolvedEvmBuy[] } | null>>({});
  const requestedBuyTokenRef = useRef(new Set<string>());
  useEffect(() => {
    const pending = new Map<string, string>();
    for (const move of rebalanceMoves) {
      const key = move.buy.key;
      if (!key.startsWith("cg:")) continue;
      if (key in resolvedBuyTokens || requestedBuyTokenRef.current.has(key)) continue;
      pending.set(key, key.slice(3));
    }
    if (pending.size === 0) return;
    pending.forEach((_, key) => requestedBuyTokenRef.current.add(key));
    let alive = true;
    Promise.all([...pending.entries()].map(async ([key, id]) => {
      try {
        const detail = await exploreDetail(id);
        const move = rebalanceMoves.find((m) => m.buy.key === key);
        if (!move) return [key, null] as const;
        const symbol = (detail.symbol || move.buy.symbol).toUpperCase();
        const name = detail.name || move.buy.name;
        const image = move.buy.imageUrl ?? detail.image ?? undefined;
        const solContract = detail.contracts.find((c) => c.network === "solana" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c.address));
        const solDecimals = typeof solContract?.decimals === "number" ? solContract.decimals : detail.decimals;
        const solana: SwapDrawerToken | undefined =
          solContract && typeof solDecimals === "number"
            ? {
                mint: solContract.address,
                symbol,
                name,
                decimals: solDecimals,
                image,
                priceUsd: typeof detail.priceUsd === "number" ? detail.priceUsd : null,
              }
            : undefined;
        const evm: ResolvedEvmBuy[] = [];
        for (const contract of detail.contracts) {
          const chainReference = EVM_NETWORK_REFERENCE[contract.network];
          if (!chainReference || !SUPPORTED_EVM_SWAP_REFERENCES.has(chainReference)) continue;
          if (!/^0x[0-9a-fA-F]{40}$/.test(contract.address)) continue;
          if (typeof contract.decimals !== "number") continue;
          const address = contract.address.toLowerCase();
          if (evm.some((row) => row.chainReference === chainReference && row.address === address)) continue;
          evm.push({ chainReference, address, decimals: contract.decimals, symbol, name, image, priceUsd: typeof detail.priceUsd === "number" ? detail.priceUsd : null });
        }
        const fallbackSymbol = COMMON_EVM_FALLBACK_BY_ID[id];
        if (fallbackSymbol) {
          for (const chainReference of SUPPORTED_EVM_SWAP_REFERENCES) {
            if (evm.some((row) => row.chainReference === chainReference)) continue;
            const common = evmCommonTokens(chainReference).find((token) => token.symbol.toUpperCase() === fallbackSymbol);
            if (!common) continue;
            evm.push({
              chainReference,
              address: common.address.toLowerCase(),
              decimals: common.decimals,
              symbol: common.symbol.toUpperCase(),
              name: common.name,
              image,
              priceUsd: typeof detail.priceUsd === "number" ? detail.priceUsd : null,
            });
          }
        }
        return [key, solana || evm.length > 0 ? { solana, ...(evm.length > 0 ? { evm } : {}) } : null] as const;
      } catch {
        return [key, null] as const;
      }
    })).then((entries) => {
      if (!alive) return;
      setResolvedBuyTokens((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      alive = false;
      pending.forEach((_, key) => requestedBuyTokenRef.current.delete(key));
    };
  }, [rebalanceMoves, swapTokenChoices, resolvedBuyTokens]);
  const moveAmountText = (move: RebalanceMove) => {
    const value = Math.min(move.sell.units, move.sellAmount);
    if (!(value > 0)) return "0";
    const magnitude = Math.floor(Math.log10(value));
    const places = Math.min(move.sell.decimals, Math.max(0, 4 - 1 - magnitude));
    const fixed = value.toFixed(places).replace(/\.?0+$/, "") || "0";
    return formatAmountInput(fixed, move.sell.decimals);
  };
  const drawerTargetForMove = useMemo(() => {
    const map = new Map<string, DrawerTarget>();
    for (const move of rebalanceMoves) {
      const sellMint = mintOfCoinKey(move.sell.coinKey);
      const sell = sellMint ? swapTokenChoices.find((token) => token.mint === sellMint) : null;
      const resolved = resolvedBuyTokens[move.buy.key];
      const buyMint = mintOfCoinKey(move.buy.key);
      const buySolana = resolved?.solana ?? (buyMint ? swapTokenChoices.find((token) => token.mint === buyMint) ?? null : null);
      if (sell && buySolana && sell.mint !== buySolana.mint) {
        map.set(move.id, { kind: "solana", sell, buy: buySolana });
        continue;
      }
      const sellCoin = coins.find((coin) => coin.key === move.sell.coinKey);
      const sellLegs = (sellCoin?.holdings ?? []).flatMap((h) => {
        const leg = evmLegOfMint(h.mint);
        if (!leg) return [];
        try {
          return BigInt(h.raw) > 0n ? [leg] : [];
        } catch {
          return [];
        }
      });
      const buyEvm: ResolvedEvmBuy[] = [...(resolved?.evm ?? [])];
      const buyCoin = coins.find((coin) => coin.key === move.buy.key);
      for (const h of buyCoin?.holdings ?? []) {
        const leg = evmLegOfMint(h.mint);
        if (!leg) continue;
        buyEvm.push({
          ...leg,
          decimals: h.decimals,
          symbol: move.buy.symbol.toUpperCase(),
          name: move.buy.name,
          image: move.buy.imageUrl ?? undefined,
          priceUsd: buyCoin?.priceUsd ?? null,
        });
      }
      for (const sellLeg of sellLegs) {
        const match = buyEvm.find((buy) => buy.chainReference === sellLeg.chainReference && buy.address !== sellLeg.address);
        if (!match) continue;
        map.set(move.id, {
          kind: "evm",
          chainReference: sellLeg.chainReference,
          sellAddress: sellLeg.address,
          buy: match,
        });
        break;
      }
    }
    return map;
  }, [rebalanceMoves, swapTokenChoices, resolvedBuyTokens, coins]);
  const allSwapChoices = useMemo(() => {
    const list = [...swapTokenChoices];
    for (const resolved of Object.values(resolvedBuyTokens)) {
      const token = resolved?.solana;
      if (token && !list.some((item) => item.mint === token.mint)) list.push(token);
    }
    return list;
  }, [swapTokenChoices, resolvedBuyTokens]);
  const removeTarget = (bucket: Bucket, key: string) => {
    const base = targetKeysFor(bucket);
    if (base.length <= 1) return;
    const nextList = base.filter((current) => current !== key);
    const next = { ...bucketTargets, [bucket]: nextList };
    setBucketTargets(next);
    void writePref("pid:rebalance:targets", next);
    saveTargets(next);
  };
  const applyTarget = (key: string) => {
    if (!picker) return;
    const bucket = picker.bucket;
    const base = targetKeysFor(bucket);
    const nextList = picker.index === null
      ? [...new Set([...base, key])]
      : base.map((current, index) => (index === picker.index ? key : current))
          .filter((current, index, all) => all.indexOf(current) === index);
    const next = { ...bucketTargets, [bucket]: nextList.length > 0 ? nextList : [key] };
    setBucketTargets(next);
    void writePref("pid:rebalance:targets", next);
    saveTargets(next);
    setPicker(null);
    setPickerQuery("");
    setPickerClass("all");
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

  // The shell loads the portfolio itself, so a zero total is only "empty"
  // once the read actually succeeded. Unfinished reads keep the skeleton;
  // failed/partial or unpriced reads offer a retry instead of telling a
  // funded user to go fund an account.
  const status = portfolioStatus(snapshot);
  // Keep the cloud risk level in step with the asset-derived profile.
  const savedLevelRef = useRef<number | null>(null);
  useEffect(() => {
    if (status !== "ready" || !assetsPrefLoaded || profileScore === null) return;
    if (savedLevelRef.current === level) return;
    savedLevelRef.current = level;
    riskSaveRef.current?.schedule(level);
  }, [status, assetsPrefLoaded, profileScore, level]);
  if (status === "loading") {
    return (
      <SkeletonStatus label="Loading your portfolio" className="flex flex-1 flex-col">
        <InsightHead icon={ProfileIcon} label={activeProfile.label} level={displayLevel} />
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

  if (status === "error") {
    return (
      <div className="flex flex-1 flex-col">
        <InsightHead icon={ProfileIcon} label={activeProfile.label} level={displayLevel} />
        <Section>
          <SectionHead className="flex flex-col items-start gap-4">
            <p role="alert" className="text-sm leading-5 text-muted-foreground">
              Couldn&apos;t load your portfolio. Check your connection and try again.
            </p>
            <UIButton title="Try again" variant="outline" onPress={onRetry} />
          </SectionHead>
        </Section>
      </div>
    );
  }

  if (status === "empty") {
    return (
      <div className="flex flex-1 flex-col">
        <InsightHead icon={ProfileIcon} label={activeProfile.label} level={displayLevel} />
        <Section>
          <SectionHead className="flex flex-col items-start gap-4">
            <p className="text-sm leading-5 text-muted-foreground">
              Nothing to analyse yet — fund your smart account or connect a wallet to get started.
            </p>
            <UIButton title="Go to Home" variant="outline" onPress={onGoHome} />
          </SectionHead>
        </Section>
      </div>
    );
  }

  const pickerCandidates = picker ? candidatesByBucket.get(picker.bucket) ?? [] : [];
  const pickerClasses = [...new Set(pickerCandidates.map((candidate) => candidate.classKey).filter((key): key is StandardKey => key !== null))];
  const moveGroups = BUCKETS.map((bucket) => ({
    bucket,
    moves: rebalanceMoves.filter((move) => move.toBucket === bucket),
  })).filter((group) => group.moves.length > 0);
  const candidateFor = (bucket: Bucket, key: string) =>
    candidatesByBucket.get(bucket)?.find((candidate) => candidate.key === key)
    ?? rebalanceMoves.find((move) => move.toBucket === bucket && move.buy.key === key)?.buy
    ?? null;
  const pickerSelected = picker && picker.index !== null ? targetKeysFor(picker.bucket)[picker.index] ?? null : null;
  const pickerOptions = picker
    ? pickerCandidates.filter((candidate) => {
        if (pickerClass !== "all" && candidate.classKey !== pickerClass) return false;
        const query = pickerQuery.trim().toLowerCase();
        if (!query) return true;
        const label = candidate.classKey ? ASSET_STANDARDS[candidate.classKey].label : "";
        return `${candidate.symbol} ${candidate.name} ${label}`.toLowerCase().includes(query);
      }).slice(0, pickerQuery.trim() ? 40 : 15)
    : [];

  const drawerTarget = swapDrawerMove ? drawerTargetForMove.get(swapDrawerMove.id) ?? null : null;
  const drawerBuy: SwapDrawerToken | null = drawerTarget
    ? drawerTarget.kind === "solana"
      ? drawerTarget.buy
      : {
          mint: drawerTarget.buy.address,
          symbol: drawerTarget.buy.symbol,
          name: drawerTarget.buy.name,
          decimals: drawerTarget.buy.decimals,
          image: drawerTarget.buy.image,
          priceUsd: drawerTarget.buy.priceUsd ?? null,
        }
    : null;
  const drawerBuyPrice = drawerBuy?.priceUsd ?? null;
  const drawerAmount = swapDrawerMove && drawerBuy && drawerBuyPrice && drawerBuyPrice > 0
    ? (() => {
        const digits = Math.min(9, Math.max(0, drawerBuy.decimals));
        const fixed = (swapDrawerMove.notionalUsd / drawerBuyPrice).toFixed(digits).replace(/\.?0+$/, "");
        return formatAmountInput(fixed || "0", drawerBuy.decimals);
      })()
    : undefined;
  const drawerEvmTargets = drawerTarget?.kind === "evm"
    ? (() => {
        const chain = (getCachedChains() ?? []).find(
          (c) => c.namespace === "eip155" && c.reference === drawerTarget.chainReference,
        );
        return [{
          chainReference: drawerTarget.chainReference,
          chainName: chain?.name ?? `Chain ${drawerTarget.chainReference}`,
          tokenAddress: drawerTarget.buy.address,
          decimals: drawerTarget.buy.decimals,
        }];
      })()
    : undefined;

  return (
    <div className="graph-fade flex flex-1 flex-col">
      {saveError && (
        <p role="alert" className="px-6 pb-2 font-sans text-sm text-danger">{saveError}</p>
      )}
      <InsightHead
        icon={ProfileIcon}
        label={activeProfile.label}
        level={displayLevel}
        onPress={() => setShowRisk(true)}
        actions={
          <div className="flex flex-row items-center gap-2">
            <IconButton
              label="Connect AI assistant"
              icon={<Bot size={16} className="text-foreground" />}
              onPress={onOpenAiAssistants}
            />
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
            <span className="text-xs text-muted-foreground">Illustrative, not a forecast</span>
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
              {rebalanceMoves.length > 0 ? (
                <>
                  <ArrowDownUp size={16} className="text-accent" aria-hidden />
                  {rebalanceMoves.length} moves · ~{formatAmount(toDisplay(rebalancePlan.estimatedMoveUsd), currency)}
                </>
              ) : (
                <>
                  <Check size={16} className="text-success" aria-hidden />
                  On target
                </>
              )}
            </span>
            <UIButton
              title={rebalanceMoves.length > 0 ? "Review plan" : "Swap"}
              icon={<ArrowDownUp size={16} />}
              variant="outline"
              onPress={() => {
                if (rebalanceMoves.length > 0) {
                  setPicker(null);
                  setShowRebalance(true);
                } else {
                  onSwap();
                }
              }}
            />
          </div>
          {rebalanceMoves.length > 0 && (
            <div className="-mx-6 flex flex-col gap-4">
              {moveGroups.map(({ bucket, moves }) => (
                <div key={bucket} className="flex flex-col">
                  <h3 className="px-6 pb-1 text-xs font-medium text-muted-foreground">{bucket}</h3>
                  {moves.map((move) => (
                    <div key={move.id} className="flex items-center gap-3 px-6 py-2">
                      <Pressable
                        onPress={() => {
                          setPicker(null);
                          setShowRebalance(true);
                        }}
                        accessibilityLabel={`Review ${move.sell.symbol} to ${move.buy.symbol}`}
                        style={{ flexDirection: "row" }}
                        className="min-w-0 flex-1 items-center gap-3 rounded-md hover:bg-hover"
                      >
                        <span className="flex shrink-0 items-center" aria-hidden>
                          <CoinIcon
                            symbol={move.sell.symbol}
                            image={move.sell.imageUrl ?? undefined}
                            className="h-8 w-8 bg-black"
                          />
                          <CoinIcon
                            symbol={move.buy.symbol}
                            image={move.buy.imageUrl ?? undefined}
                            className="-ml-2 h-8 w-8 bg-black text-xs ring-2 ring-card"
                          />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-left text-sm text-foreground">
                          {move.sell.symbol} / {move.buy.symbol}
                        </span>
                        <span className="shrink-0 font-sans text-xs tabular-nums text-muted-foreground">
                          {formatAmount(toDisplay(move.notionalUsd), currency)}
                        </span>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          if (!drawerTargetForMove.has(move.id)) {
                            toast.error("This token pair isn't available to swap yet.");
                            return;
                          }
                          setSwapDrawerMove(move);
                        }}
                        accessibilityLabel={`Swap ${move.sell.symbol} to ${move.buy.symbol}`}
                      >
                        <span
                          title={drawerTargetForMove.has(move.id) ? undefined : "This token pair isn't available to swap yet"}
                          className={`flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium ${
                            drawerTargetForMove.has(move.id)
                              ? "border-border bg-elevated text-foreground hover:bg-hover"
                              : "cursor-not-allowed border-line bg-card text-muted-foreground opacity-50"
                          }`}
                        >
                          <ArrowDownUp size={14} aria-hidden />
                          Swap
                        </span>
                      </Pressable>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </SectionHead>
      </Section>

      <BottomSheet
        visible={showRebalance}
        title={picker ? (picker.index === null ? "Add token" : "Choose token") : "Rebalance plan"}
        onClose={() => {
          if (picker) {
            setPicker(null);
            setPickerQuery("");
            setPickerClass("all");
          } else {
            setShowRebalance(false);
          }
        }}
      >
        {picker ? (
          <div className="flex flex-col gap-4">
            <TextField
              aria-label="Search tokens"
              value={pickerQuery}
              onChangeText={setPickerQuery}
              placeholder="Search token or class"
              autoCapitalize="none"
              autoCorrect={false}
            />
            {pickerClasses.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {pickerClasses.map((key) => (
                  <Pressable
                    key={key}
                    onPress={() => setPickerClass(pickerClass === key ? "all" : key)}
                    accessibilityLabel={ASSET_STANDARDS[key].label}
                    accessibilityState={{ selected: pickerClass === key }}
                  >
                    <span
                      className={`rounded-md px-2 py-1 text-xs font-medium ${
                        pickerClass === key
                          ? "bg-elevated text-foreground"
                          : "text-muted-foreground hover:bg-hover"
                      }`}
                    >
                      {ASSET_STANDARDS[key].label}
                    </span>
                  </Pressable>
                ))}
              </div>
            )}
            <div className="-mx-5 flex flex-col">
              {pickerOptions.length === 0 ? (
                <p className="px-5 py-3 text-sm text-muted-foreground">No token matches.</p>
              ) : (
                pickerOptions.map((candidate) => (
                  <ListRow
                    key={candidate.key}
                    onPress={() => applyTarget(candidate.key)}
                    accessibilityLabel={`Use ${candidate.symbol} ${candidate.name}`}
                  >
                    <CoinIcon symbol={candidate.symbol} image={candidate.imageUrl ?? undefined} className="bg-black" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-2 truncate font-sans text-sm font-medium text-foreground">
                        {candidate.symbol}
                        {candidate.held && <span className="text-xs font-normal text-muted-foreground">Held</span>}
                      </span>
                      <span className="truncate font-sans text-xs text-muted-foreground">
                        {candidate.name}
                        {candidate.classKey ? ` · ${ASSET_STANDARDS[candidate.classKey].label}` : ""}
                      </span>
                    </span>
                    {candidate.key === pickerSelected && (
                      <Check size={16} className="shrink-0 text-accent" aria-hidden />
                    )}
                  </ListRow>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="-mx-5 flex flex-col gap-4">
            {rebalanceMoves.length === 0 ? (
              <p className="px-5 text-sm text-muted-foreground">On target.</p>
            ) : (
              moveGroups.map(({ bucket }) => {
                const keys = targetKeysFor(bucket);
                return (
                  <div key={bucket} className="flex flex-col">
                    <h3 className="px-5 pb-1 text-xs font-medium text-muted-foreground">{bucket}</h3>
                    {keys.map((key, index) => {
                      const token = candidateFor(bucket, key);
                      if (!token) return null;
                      return (
                        <div key={key} className="flex items-center gap-2 px-5 py-2">
                          {keys.length > 1 && (
                            <Pressable
                              onPress={() => removeTarget(bucket, key)}
                              accessibilityLabel={`Remove ${token.symbol}`}
                            >
                              <span className="flex h-9 w-9 items-center justify-center rounded-md text-danger hover:bg-danger/10">
                                <X size={16} aria-hidden />
                              </span>
                            </Pressable>
                          )}
                          <Pressable
                            onPress={() => {
                              setPickerQuery("");
                              setPickerClass("all");
                              setPicker({ bucket, index });
                            }}
                            accessibilityLabel={`Change ${token.symbol}`}
                            style={{ flexDirection: "row" }}
                            className="flex min-w-0 flex-1 items-center gap-3 rounded-md hover:bg-hover"
                          >
                            <CoinIcon symbol={token.symbol} image={token.imageUrl ?? undefined} className="bg-black" />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate font-sans text-sm font-medium text-foreground">{token.symbol}</span>
                              <span className="truncate font-sans text-xs text-muted-foreground">
                                {token.name}
                                {token.classKey ? ` · ${ASSET_STANDARDS[token.classKey].label}` : ""}
                              </span>
                            </span>
                            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden />
                          </Pressable>
                        </div>
                      );
                    })}
                    <ListRow
                      onPress={() => {
                        setPickerQuery("");
                        setPickerClass("all");
                        setPicker({ bucket, index: null });
                      }}
                      accessibilityLabel={`Add token to ${bucket}`}
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-black text-muted-foreground">
                        <Plus size={16} aria-hidden />
                      </span>
                      <span className="flex-1 font-sans text-sm text-muted-foreground">Add token</span>
                    </ListRow>
                  </div>
                );
              })
            )}
          </div>
        )}
      </BottomSheet>


      <BuyDrawer
        visible={swapDrawerMove !== null}
        onClose={() => setSwapDrawerMove(null)}
        heldCoins={coins}
        outputMint={drawerTarget?.kind === "solana" ? drawerTarget.buy.mint : ""}
        outputSymbol={drawerBuy?.symbol ?? swapDrawerMove?.buy.symbol ?? ""}
        outputName={drawerBuy?.name ?? swapDrawerMove?.buy.name ?? ""}
        outputDecimals={drawerBuy?.decimals ?? 9}
        outputImage={drawerBuy?.image ?? swapDrawerMove?.buy.imageUrl ?? undefined}
        outputPriceUsd={drawerBuyPrice}
        mode="swap"
        outputChoices={allSwapChoices}
        evmTargets={drawerEvmTargets}
        initialPayMint={
          drawerTarget?.kind === "solana"
            ? drawerTarget.sell.mint
            : drawerTarget?.kind === "evm"
              ? drawerTarget.sellAddress
              : null
        }
        initialAmount={drawerAmount}
      />

      <BottomSheet
        visible={showRisk}
        title="Risk profile"
        onClose={() => setShowRisk(false)}
      >
        <div className="flex flex-col gap-4">
          <Card className="flex items-center gap-3 p-4">
            <span className="font-sans text-2xl font-semibold tabular-nums text-foreground">
              {displayLevel === null ? "Unrated" : displayLevel.toFixed(1)}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="font-sans text-sm font-semibold text-foreground">
                {displayLevel === null ? "No rated assets" : activeProfile.label}
              </span>
              <span className="font-sans text-xs text-muted-foreground">
                Pick the assets that count — score is balance-weighted.
              </span>
            </span>
          </Card>
          <div className="-mx-5 flex flex-col">
            {riskAssets.length === 0 ? (
              <p className="px-5 text-sm text-muted-foreground">No assets yet.</p>
            ) : (
              riskAssets.map((asset) => {
                const selectable = asset.risk !== null;
                const selected = selectable && !excludedAssets.includes(asset.key);
                return (
                  <ListRow
                    key={asset.key}
                    onPress={selectable ? () => toggleRiskAsset(asset.key) : undefined}
                    disabled={!selectable}
                    accessibilityLabel={`${asset.symbol} risk ${asset.risk === null ? "unrated" : asset.risk.toFixed(1)}`}
                    className={selectable ? undefined : "opacity-50"}
                  >
                    {asset.symbol === "Cash" ? (
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-elevated text-muted-foreground">
                        <Banknote size={16} aria-hidden />
                      </span>
                    ) : (
                      <CoinIcon symbol={asset.symbol} image={asset.image} className="bg-black" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-sans text-sm font-medium text-foreground">{asset.symbol}</span>
                      <span className="truncate font-sans text-xs text-muted-foreground">{asset.name}</span>
                    </span>
                    <span className="shrink-0 font-sans text-xs tabular-nums text-muted-foreground">
                      {asset.risk === null ? "Unrated" : asset.risk.toFixed(1)}
                    </span>
                    <span className="flex h-9 w-6 shrink-0 items-center justify-center">
                      {selected && <Check size={16} className="text-accent" aria-hidden />}
                    </span>
                  </ListRow>
                );
              })
            )}
          </div>
        </div>
      </BottomSheet>

      <BottomSheet
        visible={showProjection}
        title="Projection"
        onClose={() => setShowProjection(false)}
        onBack={projectionStep === "result" ? () => setProjectionStep("input") : undefined}
        backLabel="Back to investment"
      >
        {projectionStep === "input" ? (
          <div className="flex flex-col gap-4">
            <Label>Investment ({currency})</Label>
            <NumberField
              className="[--placeholder:var(--color-muted-foreground)]"
              value={monthly}
              onChangeText={setMonthly}
            />
            {/* Segmented choice under the field: what the entered amount is per. */}
            <SegmentedControl
              value={perYear ? "year" : "month"}
              onValueChange={(value) => {
                if (typeof value === "string") setPerYear(value === "year");
              }}
              aria-label="Investment period"
              className="flex w-full gap-1 rounded-md border border-border p-1"
            >
              <SegmentedControlItem
                value="month"
                className="flex-1 rounded-sm px-2 py-1.5 text-center font-sans text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground data-checked:bg-accent data-checked:text-accent-foreground"
              >
                Per month
              </SegmentedControlItem>
              <SegmentedControlItem
                value="year"
                className="flex-1 rounded-sm px-2 py-1.5 text-center font-sans text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground data-checked:bg-accent data-checked:text-accent-foreground"
              >
                Per year
              </SegmentedControlItem>
            </SegmentedControl>
            <p className="text-xs text-muted-foreground">
              {model ? `Growth assumption ${pct(model.annualReturn)}/yr.` : "Return evidence incomplete."}
            </p>
            <UIButton title="Done" className="w-full" onPress={() => setProjectionStep("result")} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <HorizonTabs value={projectionHorizon} onChange={setProjectionHorizon} />
            <div className="-mx-5">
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
            <p className="text-xs text-muted-foreground">Illustrative only · fees and taxes excluded.</p>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
