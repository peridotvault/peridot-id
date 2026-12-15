#!/usr/bin/env python3
"""Build Insight monthly class proxies from Yahoo Finance chart API.

Sources (fetched 2026-12-15):
- Yahoo Finance monthly bars for major crypto assets (equal-weight,
  monthly-rebalanced basket) -> cryptoLarge / cryptoEtf proxy.
- Yahoo Finance monthly adjusted closes for IJH (S&P MidCap 400 ETF)
  -> equityMid proxy.
- Yahoo Finance monthly adjusted closes for TQQQ/SQQQ/UPRO/SPXU
  (equal-weight, monthly-rebalanced basket) -> leveraged/inverse proxy.

Writes apps/wallet/src/feat/chain/utils/cryptoBasketMonthly.ts and
marketProxiesMonthly.ts. Partial current month (2026-12) is excluded.
"""
import datetime, json, urllib.request

UA = {"User-Agent": "Mozilla/5.0"}
END = "2026-11"
CRYPTO = [
    "BTC-USD", "ETH-USD", "XRP-USD", "BNB-USD", "SOL-USD", "ADA-USD",
    "DOGE-USD", "LTC-USD", "BCH-USD", "XLM-USD", "TRX-USD", "EOS-USD",
    "LINK-USD", "DOT-USD", "AVAX-USD", "ATOM-USD", "XTZ-USD", "NEO-USD",
    "ETC-USD", "SHIB-USD", "NEAR-USD", "ALGO-USD", "FIL-USD", "ICP-USD",
    "AAVE-USD", "MKR-USD",
]
LEVERAGED = ["TQQQ", "SQQQ", "UPRO", "SPXU"]


def fetch(symbol, adjusted=False, range_="max"):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range={range_}&interval=1mo"
    req = urllib.request.Request(url, headers=UA)
    res = json.load(urllib.request.urlopen(req, timeout=15))["chart"]["result"][0]
    values = res["indicators"].get("adjclose", [{}])[0].get("adjclose") if adjusted else None
    if not values:
        values = res["indicators"]["quote"][0]["close"]
    out = {}
    for t, v in zip(res["timestamp"], values):
        if not v:
            continue
        month = datetime.datetime.fromtimestamp(t, datetime.UTC).strftime("%Y-%m")
        if month <= END:
            out[month] = float(v)
    return out


def basket_index(series, floor):
    months = sorted({m for s in series.values() for m in s if m >= floor})
    index = [100.0]
    for i in range(1, len(months)):
        cur, prev = months[i], months[i - 1]
        returns = [
            s[cur] / s[prev] - 1
            for s in series.values()
            if cur in s and prev in s and s[prev] > 0
        ]
        index.append(index[-1] * (1 + sum(returns) / len(returns)))
    return list(zip(months, index))


def ts_rows(rows, value_key, fmt):
    return "\n".join(
        f'  {{ month: "{m}", {value_key}: {format(v, fmt)} }},' for m, v in rows
    )


def main():
    crypto = {s: fetch(s) for s in CRYPTO}
    crypto_index = basket_index(crypto, "2014-10")
    crypto_out = (
        "// Equal-weight monthly-rebalanced basket of major crypto assets\n"
        "// (Yahoo Finance monthly closes, fetched 2026-12-15; constituents added\n"
        "// as their data starts). Source and limits: docs/research/horizon-dependent-returns.md.\n"
        f"export const CRYPTO_BASKET_SYMBOLS: readonly string[] = [{', '.join(repr(s) for s in CRYPTO)}];\n"
        "export const CRYPTO_BASKET_MONTHLY: readonly { month: string; value: number }[] = [\n"
        + ts_rows(crypto_index, "value", ".4f")
        + "\n];\n"
    )
    open("apps/wallet/src/feat/chain/utils/cryptoBasketMonthly.ts", "w").write(crypto_out)

    ijh = fetch("IJH", adjusted=True)
    ijh_rows = sorted(ijh.items())
    lev = {s: fetch(s, adjusted=True) for s in LEVERAGED}
    lev_index = basket_index(lev, "2010-03")
    proxies_out = (
        "// Monthly proxy levels (Yahoo Finance, fetched 2026-12-15).\n"
        "// equityMid: IJH adjusted close (S&P MidCap 400 ETF, total-return proxy).\n"
        "// leveraged: equal-weight monthly-rebalanced basket of TQQQ/SQQQ/UPRO/SPXU\n"
        "// adjusted closes. Source and limits: docs/research/horizon-dependent-returns.md.\n"
        f"export const LEVERAGED_PROXY_SYMBOLS: readonly string[] = [{', '.join(repr(s) for s in LEVERAGED)}];\n"
        "export const EQUITY_MID_MONTHLY: readonly { month: string; value: number }[] = [\n"
        + ts_rows(ijh_rows, "value", ".4f")
        + "\n];\n"
        "export const LEVERAGED_MONTHLY: readonly { month: string; value: number }[] = [\n"
        + ts_rows(lev_index, "value", ".4f")
        + "\n];\n"
    )
    open("apps/wallet/src/feat/chain/utils/marketProxiesMonthly.ts", "w").write(proxies_out)
    print("crypto", len(crypto_index), crypto_index[0][0], crypto_index[-1][0])
    print("ijh", len(ijh_rows), ijh_rows[0][0], ijh_rows[-1][0])
    print("lev", len(lev_index), lev_index[0][0], lev_index[-1][0])


if __name__ == "__main__":
    main()
