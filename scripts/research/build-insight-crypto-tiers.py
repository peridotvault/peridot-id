#!/usr/bin/env python3
"""Build cryptoMid/Small/Micro monthly class proxies from CoinGecko Pro.

Assignments:
- current 1B-10B cap coins (top 24) -> cryptoMid sample
- current 100M-1B cap coins (top 30) -> cryptoSmall sample
- current <100M cap coins (top 18) + curated failed/old micro coins -> cryptoMicro

A sample is an equal-weight, monthly-rebalanced basket; every coin enters on
its first month with data. Includes curated failed/faded assets to reduce the
survivor-only view. Requires COINGECKO_PRO_API_KEY (or apps/api/.env). Writes
apps/wallet/src/feat/chain/utils/cryptoTiersMonthly.ts and excludes 2026-12.
"""
import datetime, json, os, re, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV = ROOT / "apps/api/.env"
KEY = os.environ.get("COINGECKO_PRO_API_KEY")
if not KEY and ENV.exists():
    m = re.search(r"^COINGECKO_PRO_API_KEY=(.+)$", ENV.read_text(), re.M)
    KEY = m.group(1).strip() if m else None
if not KEY:
    raise SystemExit("COINGECKO_PRO_API_KEY required")

H = {"x-cg-pro-api-key": KEY, "User-Agent": "PeridotID-ResearchSeeder/1.0"}
PRO = "https://pro-api.coingecko.com/api/v3"
END = "2026-11"

RESERVE_STABLES = {"USDC", "USDT", "PYUSD", "FDUSD", "TUSD", "USDG", "EURC", "DAI", "USDS", "USDE", "GHO", "USYC", "USD1", "EURC"}
GOLDS = {"XAUT", "PAXG", "KGLD", "XAUM", "XAUM"}
BROAD_ETFS = {"SPYX", "QQQX", "VTIX", "IVVX", "VOOX", "VOO", "SPY", "QQQ", "VTI", "IVV"}
STOCK_RE = re.compile(r"XSTOCK|TOKENIZED (STOCK|EQUITY)|\bSHARES\b", re.I)
def crypto_only(c):
    symbol = (c.get("symbol") or "").upper()
    name = (c.get("name") or "")
    if symbol in RESERVE_STABLES or re.search(r"stable|usd|gold|tether gold|euro", name, re.I): return False
    if symbol in GOLDS or "GOLD" in name.upper(): return False
    if symbol in BROAD_ETFS or "ETF" in name.upper(): return False
    if STOCK_RE.search(name): return False
    return True
MID_CURATED = ["ethereum-classic", "litecoin", "stellar", "monero", "bitcoin-cash", "chainlink", "polkadot", "avalanche-2", "uniswap", "aave", "cosmos", "algorand", "filecoin", "internet-computer", "near", "render-token", "arbitrum", "optimism", "aptos", "sui", "injective-protocol", "the-graph", "maker", "sei-network"]
SMALL_CURATED = ["eos", "neo", "iota", "dash", "zcash", "waves", "ontology", "qtum", "icon", "siacoin", "decred", "ardor", "bitshares", "steem", "nem", "vechain", "flow", "chiliz", "gala", "the-sandbox", "decentraland", "enjincoin", "basic-attention-token", "curve-dao-token", "convex-finance", "yearn-finance", "sushi", "compound-governance-token", "pancakeswap-token", "thorchain"]
MICRO_CURATED = ["terra-luna", "terrausd", "ftx-token", "serum", "celsius-degree-token", "bitconnect", "namecoin", "peercoin", "feathercoin", "novacoin", "primecoin", "vertcoin", "digibyte", "gridcoin", "curecoin", "worldcoin", "bitcoindark", "nxt", "counterparty", "burst", "nxt", "bytecoin", "monacoin", "viacoin", "einsteinium", "potcoin", "quark", "blackcoin", "reddcoin", "syscoin", "particl", "pivx", "nav-coin", "htmlcoin", "electroneum"]


def get(url):
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers=H)
            return json.load(urllib.request.urlopen(req, timeout=30))
        except Exception as e:
            if attempt == 4:
                raise
            time.sleep(2 + attempt)


def markets(page, per_page=250):
    return get(f"{PRO}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page={per_page}&page={page}&sparkline=false")


CACHE = Path("/tmp/peridot-cg-daily.json")
CACHE_DATA = json.loads(CACHE.read_text()) if CACHE.exists() else {}

def daily_prices(coin_id):
    data = CACHE_DATA.get(coin_id)
    if data is None:
        try:
            data = get(f"{PRO}/coins/{coin_id}/market_chart?vs_currency=usd&days=max&interval=daily")
        except Exception:
            data = {}
        CACHE_DATA[coin_id] = data
        try:
            CACHE.write_text(json.dumps(CACHE_DATA))
        except Exception:
            pass
    out = {}
    for t, price in data.get("prices", []):
        if not price:
            continue
        dt = datetime.datetime.fromtimestamp(t / 1000, datetime.UTC)
        month = dt.strftime("%Y-%m")
        if month <= END:
            out[month] = float(price)
    return out


def basket(series):
    months = sorted({m for s in series.values() for m in s})
    index = [100.0]
    used = [0]
    for i in range(1, len(months)):
        cur, prev = months[i], months[i - 1]
        rets = [s[cur] / s[prev] - 1 for s in series.values() if cur in s and prev in s and s[prev] > 0]
        if not rets:
            continue
        used.append(len(rets))
        index.append(index[-1] * (1 + sum(rets) / len(rets)))
    out_months = months[: len(index)]
    return list(zip(out_months, index)), used


def stats(points, years):
    mo = years * 12
    if len(points) <= mo:
        return None
    vals = [v for _, v in points]
    rs = sorted(vals[i] / vals[i - mo] - 1 for i in range(mo, len(vals)))
    def q(p):
        at = (len(rs) - 1) * p
        lo, hi = int(at), min(int(at) + 1, len(rs) - 1)
        return rs[lo] + (rs[hi] - rs[lo]) * (at - lo)
    return {"count": len(rs), "losses": sum(1 for r in rs if r < 0), "median": q(.5), "low": q(.1), "high": q(.9), "worst": rs[0]}


def moments(points):
    import math, statistics
    vals = [v for _, v in points]
    rets = [math.log(vals[i] / vals[i - 1]) for i in range(1, len(vals))]
    mean = statistics.mean(rets)
    var = statistics.variance(rets)
    vol = (var * 12) ** .5
    return {"volatility": vol, "annualReturn": math.exp(mean * 12 + var * 12 / 2) - 1}


def main():
    top = []
    for page in (1, 2, 3, 4):
        batch = markets(page)
        top.extend(batch)
        if len(batch) < 250:
            break
    ids = {c.get("id"): c for c in top if c.get("id")}
    def eligible(cid, lo, hi):
        c = ids.get(cid)
        if not c or not crypto_only(c):
            return False
        cap = c.get("market_cap") or 0
        return lo <= cap < hi
    mid_ids = []
    for cid in MID_CURATED:
        if cid and cid not in mid_ids and ids.get(cid) and crypto_only(ids[cid]): mid_ids.append(cid)
    for cid, c in ids.items():
        if len(mid_ids) >= 40: break
        if cid not in mid_ids and eligible(cid, 1e9, 10e9) and crypto_only(c): mid_ids.append(cid)
    small_ids = []
    for cid in SMALL_CURATED:
        if cid and cid not in mid_ids and cid not in small_ids and ids.get(cid) and crypto_only(ids[cid]): small_ids.append(cid)
    for cid, c in ids.items():
        if len(small_ids) >= 50: break
        if cid not in mid_ids and cid not in small_ids and eligible(cid, 100e6, 1e9) and crypto_only(c): small_ids.append(cid)
    micro_ids = []
    for cid in MICRO_CURATED:
        if cid and cid not in mid_ids and cid not in small_ids and cid not in micro_ids: micro_ids.append(cid)
    for cid, c in ids.items():
        if len(micro_ids) >= 60: break
        if cid not in mid_ids and cid not in small_ids and cid not in micro_ids and eligible(cid, 10e6, 100e6) and crypto_only(c): micro_ids.append(cid)
    groups = {"cryptoMid": mid_ids, "cryptoSmall": small_ids, "cryptoMicro": micro_ids}
    lines = [
        "// Equal-weight monthly-rebalanced crypto cap-tier baskets (CoinGecko Pro",
        "// daily history, fetched 2026-12-15; 2026-12 excluded). Curated faded/failed",
        "// coins included to limit survivor bias. Source/limits:",
        "// docs/research/horizon-dependent-returns.md.",
    ]
    out_stats = {}
    for name, ids in groups.items():
        series = {}
        for cid in ids:
            prices = daily_prices(cid)
            if len(prices) >= 24:
                series[cid] = prices
            time.sleep(0.7)
        points, used = basket(series)
        if not points:
            print(f"{name}: no points (series {len(series)}, ids {len(ids)})", flush=True)
            continue
        out_stats[name] = {"coins": len(series), "ids": sorted(series), "months": len(points), "first": points[0][0], "last": points[-1][0], "stats": {y: stats(points, y) for y in (1, 3, 5, 10)}, "moments": moments(points)}
        const_name = {'cryptoMid': 'CRYPTO_MID', 'cryptoSmall': 'CRYPTO_SMALL', 'cryptoMicro': 'CRYPTO_MICRO'}[name]
        lines.append(f"export const {const_name}_SYMBOLS: readonly string[] = [{', '.join(repr(x) for x in sorted(series))}];")
        lines.append(f"export const {const_name}_MONTHLY: readonly {{ month: string; value: number }}[] = [")
        for m, v in points:
            lines.append(f'  {{ month: "{m}", value: {v:.4f} }},')
        lines.append("];")
    (ROOT / "apps/wallet/src/feat/chain/utils/cryptoTiersMonthly.ts").write_text("\n".join(lines) + "\n")
    print(json.dumps(out_stats, indent=2))


if __name__ == "__main__":
    main()
