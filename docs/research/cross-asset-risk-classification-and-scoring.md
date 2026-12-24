# Cross-Asset Risk Classification and Scoring for PeridotID Insight: A Proposed Quantitative Methodology

**Document type:** Research proposal; IEEE-style technical manuscript  
**Methodology version:** 0.1 (unvalidated); documentation/presentation revision 0.1.1

**Date:** December 5, 2026; updated December 15, 2026

**Scope:** Asset taxonomy, instrument-level risk indicators, and portfolio risk measurement for `/insight` only.

## Abstract

PeridotID Insight requires a transparent method for comparing cryptocurrency, stablecoin, equity, exchange-traded fund, and tokenized-asset exposures without treating an asset-class label as a risk rating. This manuscript proposes a two-layer taxonomy separating economic exposure from the instrument through which it is held. Historical expected shortfall at 95% confidence, computed from seven-calendar-day simple returns, supplies the primary market-risk measure. Executable exit costs characterize liquidity, while documented structural evidence supplies non-compensatory risk floors. Supporting diagnostics include volatility, maximum drawdown, Amihud illiquidity, peg deviations, reserve coverage, and token-to-underlying tracking error. Proposed fixed thresholds map market and liquidity measures to integer scores from 1 to 10 and five descriptive levels; the highest component determines the instrument indicator. These thresholds, evidence-to-floor mappings, and aggregation rule are research hypotheses rather than conclusions established by the cited literature. Portfolio market risk is estimated from aligned joint returns, with separate treatment of liquidity, common dependencies, and unassessed exposures. A reproducibility and empirical evaluation protocol addresses overlapping returns, asynchronous markets, historical coverage, survivorship, and lookahead bias. The ES/liquidity/structural scoring proposal has not been empirically calibrated or validated. An accompanying historical holding-period benchmark snapshot is now available for exploratory UI comparison; it does not validate the proposed scores, thresholds, structural floors, or predictive performance.

**Index Terms—** Cross-asset risk, expected shortfall, cryptocurrency, tokenized equity, stablecoins, liquidity, risk taxonomy, portfolio covariance, reproducibility.

## I. Introduction

Insight needs to distinguish what an asset represents from how risky its observed market behavior and holding structure are. A large cryptocurrency and a small listed company cannot be ranked reliably by assigning all cryptocurrency a higher risk category than all equity. Likewise, a token referencing a large company can have limited on-chain liquidity despite substantial underlying equity capitalization.

The proposed system therefore separates (i) objective exposure classification, (ii) market and liquidity measurement, and (iii) evidence-based structural assessment. It uses established financial measurement concepts while making the product-specific transformation into a ten-point indicator explicit. Coherent risk theory [1] and expected shortfall (ES) [2] motivate the monetary-loss layer; they do not establish the proposed categorical output.

This study is strictly limited to the classification and scoring methodology of PeridotID Insight. Wallet architecture, allocation recommendations, return projections, trading execution, and the broader PeridotID product are outside its scope. It does not assess personal suitability, investment objectives, loss-bearing capacity, or risk tolerance, and is not personal financial advice. “Very Low” denotes the lowest proposed indicator band, not safety, a guarantee, or regulatory approval.

## II. Research Questions

1. **RQ1—Taxonomy:** Can measurable exposure and instrument attributes describe heterogeneous holdings without subjective labels such as “blue-chip” or “meme”?
2. **RQ2—Comparability:** Does seven-calendar-day historical ES provide useful cross-asset downside comparisons after currency, corporate-action, and market-calendar alignment?
3. **RQ3—Liquidity:** Does a fixed-notional executable exit-cost percentile reveal constraints that capitalization and reported volume omit?
4. **RQ4—Structure:** Can a documented, reproducible evidence rubric prevent apparently stable prices from concealing backing, custody, redemption, or protocol vulnerabilities?
5. **RQ5—Scoring:** Do fixed ten-point thresholds and maximum aggregation produce stable, interpretable classifications associated with subsequent adverse outcomes?
6. **RQ6—Portfolio:** How much do dependence, shared issuers, instrument wrappers, and missing coverage change conclusions based on individual assets?

RQ5 is an empirical hypothesis, not a property implied by the formulas. Different assets may legitimately receive the same score. BTC, ETH, SOL, or any equity must not receive a predetermined score based on identity or desired visual differentiation.

## III. Related Work and Methodological Attribution

Artzner, Delbaen, Eber, and Heath [1] formalize coherence through monotonicity, translation invariance, positive homogeneity, and subadditivity. Acerbi and Tasche [2] discuss ES as a tail-loss measure. These foundations support evaluating losses on a common horizon; they do not imply that discretized scores are coherent risk measures.

Amihud [3] develops a low-frequency illiquidity proxy based on absolute return relative to dollar trading volume. Applying this diagnostic to cryptocurrency requires scrutiny of venue coverage and reported volume. It is not an executable quote and does not establish the exit-cost thresholds proposed here.

Chekhlov, Uryasev, and Zabarankin [4] study drawdown-based portfolio optimization. Their work motivates retaining path-dependent diagnostics. The relative maximum drawdown reported here is not presented as their conditional drawdown optimization model. Liu, Tsyvinski, and Wu [5] study cryptocurrency market, size, and momentum factors; this motivates examining size as an explanatory attribute, not assuming capitalization determines an individual asset's risk score.

Kosse, Glowka, Mattei, and Rice [6] examine stablecoin stability and redemption limitations. Their study motivates measuring peg behavior separately from reserve and redemption evidence. S&P Global Ratings' official analytical framework [7] considers asset quality and additional structural factors. This proposal neither reproduces S&P ratings nor converts them numerically into PeridotID scores.

The original 2017 PRIIPs delegated regulation, Annex II [8], provides an example of a standardized risk-class methodology using VaR-equivalent volatility and credit-risk assessment. Its seven-class framework, holding-period assumptions, and regulatory purpose differ from this proposal. It is cited as a historical methodological comparator, not as a claim of current compliance or a source for these thresholds.

Markowitz [9] supplies the covariance-based portfolio foundation. Politis and Romano [10] supply a dependent-data resampling method relevant to uncertainty estimation. Fissler and Ziegel [11] establish joint elicitability of VaR and ES under conditions, informing comparative forecast evaluation rather than validating the proposed score bands.

| Element | Status and attribution |
|---|---|
| ES and coherent monetary-risk concepts | Established literature [1], [2] |
| Amihud ratio; drawdown diagnostics; covariance | Established concepts [3], [4], [9] |
| Stablecoin and instrument evidence dimensions | Informed by primary institutional and issuer sources [6], [7], [12] |
| Seven-day horizon, windows, eligibility gates, taxonomy cutoffs | PeridotID research design choices |
| Ten-point thresholds, structural floors, maximum aggregation | Unvalidated PeridotID hypotheses |
| Accuracy, score ordering, stability, production suitability | Unknown; require empirical evaluation |

## IV. Asset Classification Taxonomy

### A. Economic exposure and holding instrument

Each registry entry must distinguish an `exposureId` from an `instrumentId`. Exposure identifies the economic reference, such as a cryptocurrency, company, fund, currency peg, or commodity. Instrument identifies the actual holding, including chain, contract or mint, issuer, legal claim, custody arrangement, redemption channel, and wrapper dependencies.

A tokenized equity inherits its **equity size classification from the underlying company**, never from on-chain token capitalization. Token supply value remains an instrument-scale statistic. ETF assets under management (AUM) are not the market capitalization of a company and must not be substituted for constituent capitalization. Wrapped and bridged assets retain the underlying exposure identity while receiving distinct instrument records.

The xStocks issuer documentation describes tracker certificates and distinguishes economic exposure from shareholder rights [12]. This is an issuer description, not independent verification of backing or enforceability. Product-specific terms, reserve evidence, and applicable redemption restrictions must be checked for each instrument and observation date.

**Taxonomy clarification, December 15, 2026:** “Leveraged / inverse ETF” is a
product/strategy category, not an underlying economic asset class. ETF identifies
the fund wrapper; leverage multiple, direction and daily reset identify payoff
features. TQQQ (ProShares UltraPro QQQ) targets +3 times the Nasdaq-100's daily
performance before fees/expenses [23]; SQQQ (ProShares UltraPro Short QQQ)
targets -3 times its daily performance [24]. Both reference equity-index exposure;
one is leveraged long and the other leveraged inverse. These are issuer-stated
objectives, not guaranteed returns or evidence that either must lose over every
long holding period.

The prototype currently retains a `leveraged` grouping alongside exposure/size
categories for guarding unsupported simulation. That grouping must not be read
as a new asset class or proof of a universal 10/10 rating. The mixed UI taxonomy
is an implementation limitation: exposure, wrapper, direction, leverage and
reset frequency are separate dimensions in the proposed registry. Verified
issuer examples do not imply those funds, or tokenized versions, are registered
or available in PeridotID. Classification must also distinguish an ETF share
from a token claiming exposure to it.

### B. Measurable subclasses

The following fields are proposed registry dimensions; “unknown” is a valid classification value and never implies low risk.

| Exposure family | Objective subclasses and required measurements |
|---|---|
| Unpegged cryptocurrency | Circulating capitalization tier; circulating and total supply; dilution ratio where meaningful; age; venue coverage; native, wrapped, or bridged instrument |
| Equity | Underlying company capitalization tier; listing venue; share class; sector from a declared classification system; country and quotation currency |
| Stable-value instrument | Peg reference and unit; fiat-reserve-backed, crypto-collateralized, commodity-backed, algorithmic/endogenous, or hybrid mechanism; measured reserve composition; redemption rights |
| ETF/fund | Equity, fixed-income, commodity, crypto, or mixed exposures; broad versus concentrated holdings; sector/country weights; leverage multiple and reset frequency; physical versus synthetic replication |
| Commodity exposure | Reference commodity, unit, spot or futures exposure, custody and allocation model; futures maturity and roll policy where applicable |
| Unknown/unsupported | Unresolved reference, unverifiable supply, unsupported payoff, or insufficient evidence; preserve holding visibility |

Commodity-pegged instruments can be stable relative to a commodity unit while volatile in USD. Mechanism and reference are therefore separate fields. Hybrid and hedged stable-value instruments require explicit collateral and derivative exposure shares; a marketing label is insufficient.

For ETFs, record constituent weights, top-ten concentration, and the concentration statistic $H=\sum_j a_j^2$, where $a_j$ is constituent $j$'s nonnegative portfolio weight. Also record underlying equity size-weight distribution, or bond duration and credit-quality distribution as applicable. A leveraged ETF's multiday payoff cannot be inferred by multiplying the underlying seven-day return by its stated daily leverage. Use the actual fund return history and legal terms.

### C. Proposed capitalization bins

All amounts below are USD values as known at the classification timestamp. These are operational hypotheses, not universal academic definitions or risk-score cutoffs. Lower bounds are inclusive and upper bounds exclusive.

| Family | Proposed bins |
|---|---|
| Unpegged crypto circulating cap | Large: ≥$10 billion; medium: $1–10 billion; small: $100 million–1 billion; micro: <$100 million |
| Underlying company total equity cap | Mega: ≥$200 billion; large: $10–200 billion; mid: $2–10 billion; small: $300 million–2 billion; micro: $50–300 million; nano: <$50 million |

Crypto capitalization is price multiplied by verified circulating supply. Company capitalization uses a provider's documented company-level shares-outstanding methodology, with multiple share classes and FX handled consistently. Store free-float capitalization separately. Missing or implausible inputs produce an unknown size subclass rather than a zero capitalization. Stablecoins retain supply value as scale metadata and use mechanism-based subclasses instead of the unpegged-crypto bins. Weekly classification refresh and event-driven correction are proposed; retain historical classifications rather than overwriting them retrospectively.

## V. Mathematical Risk Assessment Methodology

### A. Prices, horizon, and observation calendar

Let $P_{i,t}$ denote instrument $i$'s positive USD wealth index at the fixed daily valuation cutoff $t$. The index accounts consistently for splits, distributions, and token balance multipliers. It is not the raw quoted token price when rebasing changes the units held. For currency conversion, use contemporaneous FX observations available by the cutoff, not later revised rates.

The baseline horizon is seven **calendar** days:

$$
r^{(7)}_{i,t}=\frac{P_{i,t}}{P_{i,t-7}}-1,\qquad L_{i,t}=-r^{(7)}_{i,t}. \tag{1}
$$

Returns and losses are decimal fractions; a loss of 0.04 means 4%. Seven trading sessions must not replace seven calendar days. For USD-listed equities and mixed portfolios, the proposed common cutoff is 21:00 UTC; venue timestamps and daylight-saving effects remain recorded. Exchange closure days may carry the last official valuation forward only when the closure is known and flagged. This is a valuation convention, not evidence of zero economic risk or executable liquidity. An unexpected missing crypto quote or stale observation on an open equity session is missing data, not a flat return. No backward filling from future prices is permitted. Evaluate sensitivity to synchronized market-close cutoffs and non-overlapping weekly endpoints.

Use a preferred trailing five-calendar-year window ending at the as-of cutoff, with at least two years required for a provisional market estimate. For research eligibility, additionally require valid seven-day returns for at least 95% of candidate daily endpoints and no unresolved corporate-action discontinuity. These coverage rules are proposed safeguards, not statistically established sufficiency criteria. Report the valid count, number of independent weekly endpoints, and effective tail support. A five-year overlapping series contains far fewer independent tail events than its row count suggests.

### B. Historical ES95 with fractional tail weighting

For loss variable $L$, let $\operatorname{VaR}_u(L)=\inf\{x:F_L(x)\ge u\}$. Then

$$
\operatorname{ES}_{0.95}(L)=\frac{1}{0.05}\int_{0.95}^{1}\operatorname{VaR}_u(L)\,du. \tag{2}
$$

For $n>0$ equally weighted valid historical losses sorted descending as $L_{[1]}\ge\cdots\ge L_{[n]}$, set $q=0.05n$, $k=\lfloor q\rfloor$, and $\theta=q-k$. The empirical-distribution estimator is

$$
\widehat{\operatorname{ES}}_{0.95}
=\frac{\sum_{j=1}^{k}L_{[j]}+\theta L_{[k+1]}}{q}. \tag{3}
$$

The fractional term is omitted when $\theta=0$; the empty sum is zero when $k=0$. This integrates the empirical upper quantile tail, avoiding arbitrary rounding of the number of tail observations. Ties remain in the sorted sample. For an arithmetic illustration only, $n=103$ gives $q=5.15$: five losses receive full weight and the sixth receives weight 0.15, all divided by 5.15. This is not market data or an experiment. A computable estimate from a tiny sample remains ineligible under the history policy.

Preserve the signed ES value in stored diagnostics. Only the scoring input is clipped: $x_M=\max(0,\widehat{\operatorname{ES}}_{0.95})$. ES is neither a maximum loss nor a claim that loss exceeds ES exactly 5% of the time. No normality assumption or square-root-of-time conversion is used to obtain the seven-day ES.

### C. Supporting volatility and maximum drawdown

Let $r^{(1)}_t=P_t/P_{t-1}-1$ and let $s(r^{(1)})$ be its sample standard deviation, using denominator $n_1-1$ for $n_1$ valid daily observations. The descriptive convention is

$$
\widehat{\sigma}_{\mathrm{ann}}=\sqrt{365}\,s(r^{(1)}),\qquad
\operatorname{MDD}=\max_t\left(1-\frac{P_t}{\max_{s\le t}P_s}\right). \tag{4}
$$

The first formula applies to the declared calendar-day series. A session-only equity diagnostic may instead use $\sqrt{252}$ and must be labeled separately. Annualization is approximate under serial dependence and is not a forecast. Report MDD's window, peak date, trough date, and recovery status. Neither diagnostic adds an extra weighted component in version 0.1; doing so could duplicate information already represented in market ES.

### D. Amihud illiquidity and executable exit costs

For $N$ valid trading observations with positive USD volume $V_t$, use

$$
\operatorname{ILLIQ}=\frac{1}{N}\sum_{t=1}^{N}\frac{|r^{(1)}_t|}{V_t}. \tag{5}
$$

The ratio has inverse-USD units and is a diagnostic inspired by [3]. Zero-volume observations cannot be divided through or silently discarded: report their frequency separately. Distinguish known market closures from absence of trades in an open market. Publish venue selection, suspected wash-volume exclusions, and aggregation rules. ILLIQ is not the primary liquidity score because reported turnover does not establish accessible exit capacity.

For a benchmark sale of $Q=\$1{,}000$, define quantity $u_t=Q/p^{\mathrm{ref}}_t$, using an independently timestamped, reliable unit reference price. Let $O_t(u_t)$ be quoted output converted to USD after route fees, spread, price impact, network charges, and other unavoidable exit costs, without double counting charges already included. Then

$$
C_t(Q)=\max\left(0,1-\frac{O_t(u_t)}{Q}\right),\qquad
x_L=\widehat{Q}_{0.95}\{C_t(Q)\}. \tag{6}
$$

Use a predeclared hourly schedule over the preceding 30 calendar days. For $m$ valid observations sorted ascending, define the percentile by the nearest-rank rule $C_{(\lceil0.95m\rceil)}$. Record sampling timestamps, requested quantity, route, venues, settlement asset and its USD value, quote expiry, and whether redemption was accessible to the modeled holder. A quote is an executable-path estimate, not a guarantee of realized execution; compare quotes with fills in later validation.

As a proposed eligibility gate, require at least 95% of scheduled requests to have either valid quotes or verified economic no-exit outcomes. A verified absence of an accessible exit route receives a conservative **research stress cost** of 100% for that observation and a separate availability flag; it is not a claim of permanent zero recovery. Provider outages, rate limits, and ambiguous failures are missing observations, not 100% costs. Report failure causes and rate separately because P95 can conceal rare outages. Insufficient coverage yields Unrated liquidity. Closed-market quote unavailability must be retained under the declared seven-day accessibility model, not removed to improve a score.

The benchmark is standardized for comparison. Position-size sensitivity at $100, $10,000, and actual holdings must be reported separately when available; $1,000 liquidity cannot be extrapolated linearly to a large sale. All sampling rules and thresholds in this subsection are proposed PeridotID choices.

### E. Stablecoin peg, reserve, and redemption diagnostics

Let $G_t>0$ be the contractual peg value expressed in USD, including FX or commodity conversion where relevant. Define signed peg deviation $d_t=P_t/G_t-1$ on a unit-consistent price series, absolute deviation $|d_t|$, and maximum downside depeg $D^-=\max_t\max(0,-d_t)$. For tolerance $\epsilon$, the time-weighted breach fraction is

$$
F_\epsilon=\frac{\sum_t\Delta t\,\mathbf{1}(|d_t|>\epsilon)}{\sum_t\Delta t},\qquad
RC_t=\frac{\sum_j h_{j,t}A_{j,t}}{B_t}. \tag{7}
$$

Here $\Delta t$ is observed elapsed time, $A_{j,t}$ is the verified market value of reserve asset $j$, $h_{j,t}\in[0,1]$ is a disclosed eligibility/liquidity haircut, and $B_t>0$ is outstanding redemption liabilities at the same valuation time. Do not fill unobserved intervals as peg compliance. Report both gross coverage ($h_j=1$ for eligible verified assets) and haircut-adjusted coverage; exclude unverified or encumbered assets from eligible reserves and explain exclusions.

Proposed diagnostics use hourly observations and $\epsilon=0.5\%$ and $1\%$. Define recovery duration from breach onset until 24 consecutive hourly observations are within tolerance; unrecovered or interrupted episodes are right-censored, not assigned zero duration. These are measurement hypotheses, not BIS or S&P thresholds. Also report reserve composition, custodian concentration, maturity, disclosure age, assurance scope, and observed redemption completion times and restrictions. An attestation is not automatically a full audit or proof of bankruptcy protection. Missing liability or reserve evidence makes coverage unknown. Low observed ES alone cannot establish peg sustainability.

### F. Tokenized equity tracking and proxy discipline

On matched timestamps and equivalent total-return conventions, set $e_t=r^{(7)}_{\mathrm{token},t}-r^{(7)}_{\mathrm{underlying},t}$ and compute

$$
TE_7=\sqrt{\frac{1}{n_e-1}\sum_t(e_t-\bar e)^2}. \tag{8}
$$

Here $n_e>1$ is the number of aligned pairs and $\bar e$ their mean. Report mean tracking difference, $TE_7$, largest negative difference, and premium/discount relative to the token's actual underlying entitlement. Standard deviation alone misses a persistent shortfall. Correct for dividends, withholding, fees, splits, balance rebasing, and entitlement multipliers before attributing differences to tracking failure [12]. Do not annualize overlapping seven-day tracking error mechanically.

Where both histories meet the market-data gate, the proposed instrument market component is the maximum of the token and underlying ES-derived scores. This additional conservative rule is a PeridotID hypothesis; it prevents an illiquid, stale token history from making the economic exposure appear safer. Preserve both raw values.

With adequate underlying history but short token history, publish the underlying market component explicitly as a proxy and mark any complete instrument indicator **Provisional**. Require actual instrument liquidity, a completed structural review, and at least 90 calendar days with 95% valid aligned tracking observations as a proposed minimum for this proxy path. Otherwise the instrument is Unrated while available underlying diagnostics remain visible. The 90-day rule does not validate wrapper safety. Never splice underlying history into pre-inception token observations or imply that the token survived events preceding issuance. Evidence of abnormal tracking requires review and can invalidate proxy eligibility; a production tolerance remains to be calibrated.

### G. Structural evidence and missing information

Structural risk is not fully reducible to price data. An assessment must enumerate applicable issuer, custody, collateral, redemption, bridge, oracle, governance, upgrade-key, and smart-contract dependencies. Each finding needs an evidence URL or document identifier, effective date, retrieval time, scope, reviewer, rule identifier, and expiry or review date. Evidence-backed judgment remains judgment; reproducibility requires an explicit rubric and review of disagreements.

| Proposed floor $R_S$ | Evidence condition and operational interpretation |
|---|---|
| 1 | Completed applicable review with no material weakness identified; not an assertion that no structural risk exists |
| 3 | Verified additional issuer, custodian, bridge, or protocol dependency with documented functioning controls |
| 5 | Documented material control or coverage weakness without a confirmed major operational impairment |
| 7 | Verified major vulnerability in backing, redemption, or operation; for example, corroborated inability to meet a material class of due redemption requests |
| 9 | Verified severe ongoing impairment, such as a broadly effective redemption suspension or major unresolved collateral shortfall |
| 10 | Confirmed critical failure, such as a proven exploit destroying the instrument's backing or confirmed failure of the contractual claim |
| Unrated | Required evidence unavailable, contradictory, expired, or outside supported assessment capability |

These floors preserve the prior proposal and are not probabilities, external ratings, or literature-derived constants. Select the highest applicable verified floor. Missing evidence never defaults to floor 1. Proposed review frequency is monthly plus immediate event-driven reassessment; reserve-report freshness must also follow the instrument's declared reporting schedule. A missing critical dimension makes the final score Unrated even if another dimension is measurable. A verified critical incident remains prominently reported alongside Unrated status; uncertainty must not conceal known harm. “Assessed” will mean completion of the declared data process, not empirical validation of the methodology.

## VI. Cross-Asset Risk Scoring Framework

### A. Fixed thresholds and five levels

Table I preserves the proposed conversation thresholds, resolves interval boundaries, and labels them as hypotheses. All entries are percentages; calculations use unrounded decimal values. Lower bounds are inclusive and upper bounds exclusive, with the final interval unbounded above.

**Table I—Unvalidated version 0.1 score thresholds**

| Integer score | Seven-calendar-day ES95, clipped at zero | Exit cost P95 at $1,000 | Level |
|---|---|---|---|
| 1 | [0%, 0.25%) | [0%, 0.05%) | Very Low |
| 2 | [0.25%, 0.50%) | [0.05%, 0.10%) | Very Low |
| 3 | [0.50%, 1%) | [0.10%, 0.25%) | Low |
| 4 | [1%, 2%) | [0.25%, 0.50%) | Low |
| 5 | [2%, 4%) | [0.50%, 1%) | Moderate |
| 6 | [4%, 8%) | [1%, 2%) | Moderate |
| 7 | [8%, 12%) | [2%, 3%) | High |
| 8 | [12%, 20%) | [3%, 5%) | High |
| 9 | [20%, 35%) | [5%, 10%) | Very High |
| 10 | ≥35% | ≥10% | Very High |

Define boundary vectors in decimal units as

$$
\begin{aligned}
b_M&=(.0025,.005,.01,.02,.04,.08,.12,.20,.35),\\
b_L&=(.0005,.001,.0025,.005,.01,.02,.03,.05,.10),\\
f(x;b)&=1+\sum_{j=1}^{9}\mathbf{1}(x\ge b_j).
\end{aligned} \tag{9}
$$

For valid inputs, $R_M=f(x_M;b_M)$ and $R_L=f(x_L;b_L)$. Do not round a raw metric before binning. For example, exactly 0.25% ES maps to score 2. Null, infinite, or invalid values do not enter this function. Capitalization tier is not an input to Equation (9).

### B. Maximum aggregation

When every required component is available,

$$
R=\max(R_M,R_L,R_S),\qquad \ell=\left\lceil\frac{R}{2}\right\rceil. \tag{10}
$$

Levels $\ell=1,2,3,4,5$ mean Very Low, Low, Moderate, High, and Very High, respectively. The output is an **ordinal indicator**. Score 10 does not mean twice the risk of score 5, and it is not a probability of loss. Maximum aggregation prevents a low market component from compensating for a severe structural finding. It does not add correlated risks, measure their joint loss distribution, or preserve the coherence properties of monetary ES.

An illustrative component tuple $(R_M,R_L,R_S)=(2,6,7)$ yields score 7 and High. This is a mathematical example, not an asset rating. Keep the component vector, raw metrics, dominant driver, history windows, methodology version, status, and evidence visible. Two assets with the same integer score may have substantially different risks. If any required component is missing, return `Unrated` with a null final score and level, not a maximum over the available subset. A complete but proxy-based or short-history assessment remains `Provisional`; all version 0.1 indicators remain experimental regardless of data status.

### C. Presentation, international comparators, and accessibility — update 2026-12-15

The reviewed PRIIPs technical standard uses a **1–7** summary risk indicator,
with its own market/credit methodology and presentation rules [13]. It is a
regional regulatory comparator, not a universal cross-asset 1–10 rating. The
PeridotID 1–10 cutoffs must not be called an international standard, translated
linearly into a PRIIPs class, or presented as regulatory compliance. These
references do not validate class-level presets based solely on capitalization.

Keep the five bands already defined by Equation (10); presentation does not
change the scoring thresholds or the treatment of missing evidence:

| Internal score | Visible level | Product UI color | Wallet token |
| --- | --- | --- | --- |
| 1–2 | Very Low | Green | `success` |
| 3–4 | Low | Green | `success` |
| 5–6 | Moderate | Yellow | `risk-moderate` |
| 7–8 | High | Orange | `risk-high` |
| 9–10 | Very High | Red | `danger` |
| Missing/invalid | Unrated | Neutral gray | `muted-foreground` |

This palette is a **PeridotID display convention**, not an internationally
prescribed color mapping for a ten-point financial score. Green means a lower
internal band, not safety, principal protection or absence of failure risk.
No color or low band can fill in a missing required risk component.

WCAG 2.2 SC 1.4.1 requires that color not be the sole means of conveying
information [14]. Every colored indicator therefore retains its number and
visible level text, including a neutral Unrated label. Normal text targets a
minimum 4.5:1 contrast on the actual dark surfaces [15]. The current palette is
`#87e08b`, `#e8c04d`, `#f5a65b`, and `#ff5f57`; these are design choices, not
financial calibrations. Keep CSS and theme tokens synchronized.

Sort catalog rows by ascending **internal preset score**, then by display label
for tied scores. Keep unclassified rows last, without manufacturing a score.
The catalog's presets remain separate from an instrument assessment satisfying
all components of Equation (10). Use the same presentation helper in the table,
class drawer and portfolio's internal-preset summary to prevent band drift.

## VII. Portfolio-Level Risk Assessment

Let $w_i\ge0$ denote current USD value weights for a fully priced, long-only portfolio, with $\sum_i w_i=1$. On common valid seven-day endpoints,

$$
r_{p,t}^{(7)}=\sum_i w_i r_{i,t}^{(7)},\qquad
\widehat\Sigma_7=\frac{1}{n_p-1}\sum_t(\mathbf r_t-\bar{\mathbf r})(\mathbf r_t-\bar{\mathbf r})^\top,
\qquad \sigma_{p,7}=\sqrt{\mathbf w^\top\widehat\Sigma_7\mathbf w}. \tag{11}
$$

Here $n_p>1$ is the common observation count and $\mathbf r_t$ the vector of aligned returns. Equation (11) follows the covariance principle [9]. Applying Equation (3) to $L_{p,t}=-r_{p,t}^{(7)}$ gives portfolio market ES and hence $R_{M,p}$. This is a current-composition historical scenario calculation: each seven-day scenario starts at the same current weights and holds quantities within that scenario. It is not the user's realized historical performance or a daily-rebalanced portfolio backtest. Overlapping scenarios do not form a self-financing wealth path for portfolio MDD; that requires a separately specified daily holdings or rebalancing simulation.

Use a common-date return matrix rather than independently matched pairs; pairwise missing-data deletion can produce an invalid covariance matrix. Report the common history, closures, proxies, correlations, and concentration. Test sensitivity to covariance shrinkage and asynchronous prices during validation. Do not average ordinal asset scores or infer portfolio ES from a weighted average of individual ES values.

Liquidity must be evaluated at actual position quantities with shared route capacity and simultaneous sales considered. Structural exposure must aggregate common issuer, custodian, bridge, and protocol dependencies; different token tickers do not establish independence. Report stress scenarios for common failures separately from market diversification. Version 0.1 defines a portfolio **market** score only; it does not claim a validated all-risk portfolio score obtained by applying asset maximum aggregation indiscriminately.

For priced holdings, assessment coverage is $C=\sum_i v_i\mathbf{1}(i\text{ has complete components})/\sum_i v_i$, where $v_i$ is current USD value. Show provisional coverage separately. If any holdings cannot be priced, disclose their identities and quantities and label value coverage incomplete; do not omit them from an apparently complete denominator. Unrated exposures are not zero-risk assets. Any renormalized assessed-subportfolio calculation must be labeled as such and must not substitute for a whole-portfolio estimate. Report whole-portfolio market risk as unavailable when required aligned returns fail the gate.

## VIII. Data Requirements and Reproducibility

### A. Proposed configuration

| Parameter | Research baseline |
|---|---|
| Valuation currency and cutoff | USD; daily 21:00 UTC; explicit source timestamps |
| Return horizon and ES confidence | Seven calendar days; 95% |
| Preferred/minimum history | Five years preferred; two years minimum for provisional market estimation |
| Market series coverage | ≥95% valid candidate seven-day endpoints; unresolved action errors disqualify |
| Quote window, schedule, notional | Trailing 30 days; hourly; $1,000 sells |
| Quote evidence coverage | ≥95% classified scheduled observations |
| Token proxy tracking gate | ≥90 calendar days; ≥95% aligned observations; actual liquidity and structural evidence |
| Recalculation | Market metrics daily; quote metrics daily; taxonomy weekly |
| Structural review | Monthly and event-driven; source-specific freshness rules |

These parameters are research defaults rather than validated production requirements. A five-year sample without sufficient tail-event diversity may still be unreliable. All departures must be versioned and disclosed.

### B. Source and storage requirements

Candidate inputs include a documented crypto market-data provider such as CoinGecko, an equity and corporate-actions provider, fund holdings disclosures, issuer documents, chain records, and accessible route-quote providers. These are a procurement plan, not a claim that any integration, licensed dataset, or historical quote archive already exists. Confirm each provider's timestamp definitions, historical revisions, supply methodology, venue coverage, licensing, and retention rights before use.

Store raw snapshots or permitted immutable references, content hashes, provider identifiers, contract addresses, chain IDs, exposure mappings, quotation currencies, decimals, corporate-action factors, and source availability times. Maintain both economic event time and the time the information became available. For each run retain configuration, code/version identifier, input hashes, exclusion decisions, rounding and percentile conventions, evidence rules, random seeds for resampling, and output metrics. Do not claim reproducibility from a live URL alone.

A production assessment record should include separate taxonomy, raw metrics, component scores, final indicator, status/reason codes, assessed timestamp, evidence identifiers, data coverage, proxy flags, and methodology version. Formula calculation should be deterministic. Language-model explanations, if later added, must not invent missing scores or substitute for evidence review.

### C. Verification performed for this manuscript

Bibliographic identities were checked against publisher pages, author-hosted records or manuscripts, and publisher-deposited Crossref DOI metadata. Official institution and issuer pages were consulted directly. Access date is December 5, 2026. Where publisher full-text access failed, DOI identity was cross-checked with the author record and DOI metadata rather than treated as proof of full-text access. References use journal issue years rather than later website upload dates. The drawdown article's pagination follows publisher-deposited metadata (13–58), rather than the differing page range on an author publication list. Official web documents without a stated publication date are identified as undated; no DOI is invented for them.

This verification establishes source identity and relevant methodological support. It does not validate the PeridotID thresholds, independently verify issuer reserves, or establish that mutable web documentation remains unchanged after the access date.

## IX. Empirical Calibration and Backtesting Plan

### A. Dataset construction and preregistration

Before fitting or evaluating anything, freeze version 0.1, source contracts, inclusion criteria, data-cleaning rules, stress periods, benchmark notionals, event definitions, and primary outcomes. Build a point-in-time universe spanning capitalization strata, stablecoin mechanisms, equity sizes, fund exposures, and instrument wrappers. Include delisted equities, failed coins, terminated funds, suspended instruments, and abandoned or migrated token contracts where records permit. Track missing failures rather than excluding them silently.

Historical classifications must use supply, shares outstanding, holdings, reserves, and disclosures available at each forecast origin. Do not use today's surviving registry, current capitalization tiers, revised collateral information, or future incident reports to score earlier dates. Preserve delisting returns and verified recoveries; do not forward-fill a failed asset forever. Corporate-action adjustments must reproduce the economic return without introducing future information into predictors.

### B. Chronological evaluation and dependence

Use rolling or expanding estimation windows followed by chronological calibration, validation, and a final untouched test interval. At forecast origin $T$, all fitting inputs and evidence must have been available by $T$; evaluate subsequent loss over $(T,T+7]$. Purge training labels whose forward horizons cross a split and impose at least a seven-calendar-day separation where needed to prevent shared outcome intervals. Do not randomly split overlapping observations.

Consecutive seven-day returns share six daily increments. Their row count cannot be treated as independent sample size. Use a primary non-overlapping weekly evaluation, repeat it across the seven possible weekday offsets, and report dependence-aware uncertainty for overlapping diagnostics. Apply stationary or moving-block resampling to joint daily return vectors, reconstruct seven-day returns, and use blocks long enough to preserve the horizon and observed dependence. The stationary bootstrap [10] is an available method, not a guarantee under regime shifts. Report block-length sensitivity, clustering by date/common exposure, and the number of distinct stress episodes.

### C. Evaluation targets

Evaluate **market components** against subsequent seven-day downside and tail severity; evaluate **liquidity components** against realized exit costs, quote-to-fill deviations, slippage and route failures; evaluate **structural floors** against independently adjudicated impairment events. Test the **final maximum indicator** against a predeclared multidimensional adverse-outcome set. A high structural score need not predict higher routine price volatility, so market-only evaluation cannot validate the composite.

For market forecasts, report VaR exceedance calibration and clustering together with joint VaR–ES comparative scoring informed by [11]. An ES exceedance count alone is not an ES backtest. Check the paper's published corrections before implementing a particular scoring function. Report tail-estimation uncertainty, band transition rates, rank association, adjacent-band outcome separation, within-band heterogeneity, and results by exposure family and history length.

Compare version 0.1 with a volatility-only baseline, a capitalization-only baseline, and alternative calibrated cutoffs. Analyze whether fixed thresholds remain interpretable across market regimes and whether maximum aggregation hides additive or interacting vulnerabilities. Examine sensitivity to two versus five years, seven-day alignment, quote size, fee treatment, peg tolerance, evidence freshness, and proxy eligibility. Calibration must not force every asset class to occupy different scores or optimize for a preconceived BTC/ETH/SOL ordering.

Stress evaluation should include independently documented market crashes, stablecoin disruptions, redemption suspensions, chain or bridge failures, and liquidity outages. Do not insert synthetic pre-issuance token histories. Constructed stress scenarios are permissible only when explicitly labeled hypothetical and reported separately from realized historical observations.

### D. Decision criteria and reporting

Preregister numerical acceptance criteria after the data-feasibility audit and before viewing held-out outcomes; no defensible numerical performance target has yet been established. Require adequate event counts, interval estimates, reproducible reruns, reviewer agreement for structural evidence, and disclosure of adverse results before considering production use. Reject or revise bands if monotonic ordering is unsupported or materially unstable. Any revised thresholds receive a new methodology version and fresh held-out evaluation; never overwrite past ratings without retaining the original record.

**Current empirical status:** No collection, calibration, backtest, statistical test, or asset-specific scoring has been conducted for this manuscript. This section specifies planned work only.

## X. Limitations

Historical ES cannot anticipate every new failure mechanism or guarantee future tail coverage. Its estimate is sensitive to the window, valuation quality, nonstationarity, and sparse stress events. Calendar closure marks can distort correlation and apparent stability. Fixed bins introduce discontinuities near thresholds, and the same score can reflect very different underlying risks.

The $1,000 quote benchmark is not personal liquidation capacity. Quotes can expire, routes can fail, and settlement assets can themselves depeg. Reserve disclosures may omit encumbrances, legal complexity, or off-balance-sheet claims. Structural floors cannot remove judgment merely by attaching numerical labels. Proxy-based token assessments leave residual wrapper uncertainty, and issuer documentation is not independent assurance.

The scope is unlevered holdings and clearly understood fund/instrument exposures. Margin accounts, options, complex derivatives, lending positions, and liquidation-dependent DeFi positions require additional payoff and liability modeling; unsupported positions remain Unrated. Broader investor circumstances, tax effects, financial suitability, and investment recommendations are not inferred from this indicator.

## XI. Conclusion

This proposal defines an auditable research design for PeridotID Insight's cross-asset classification and risk indicators. It separates economic exposure from holding instruments, applies a common seven-calendar-day market-loss horizon, preserves liquidity and structural constraints, and reserves Unrated status for insufficient evidence. Established literature supports the measurement concepts; the ten-point thresholds, five levels, data gates, and maximum aggregation remain unvalidated hypotheses. The next research milestone is a reproducible point-in-time dataset and preregistered out-of-sample evaluation, not publication of purportedly validated asset ratings.

## Implementation and evidence update — December 15, 2026

The deployed-in-source catalog is currently a class-based planning/evidence
interface, not an implementation of the complete instrument-assessment pipeline
proposed above. Its 1–10 preset numbers are unvalidated product policy. Unknown
company capitalization, missing instrument metadata or absent return evidence
must remain visible as distinct gaps.

Research and dataset details are recorded in the companion
[holding-period evidence report](horizon-dependent-returns.md), including the
committed CSV, hash, generator, proxy definitions and tests. The NYU Stern
snapshot [16] covers 54 complete annual observations per benchmark, 1972–2025.
The UI computes separate overlapping 1/3/5/10-year windows rather than applying
one optimistic CAGR to every horizon. Those historical frequencies are not
future loss probabilities. The index proxies are not individual-stock forecasts.

The review incorporates Erb and Harvey's gold research [17], Bessembinder's
individual-equity research [18], the crypto survivorship/delisting study [19],
and primary SEC and BIS evidence on leveraged funds, bankruptcy and stablecoins
[20]–[22]. These sources support distinguishing holding-period distributions,
permanent loss and instrument mechanisms; they do not provide universal returns
or 1–10 scores for each capitalization tier.

Unsupported crypto return presets have been removed; matching point-in-time,
delisting-adjusted cohorts remain unavailable. Leveraged/inverse funds are
separated from broad ETFs. The synthetic benchmark-proxy simulation excludes
exact-zero failures; a separate -100% zero-recovery stress for an affected
position is shown without inventing event probabilities. For tokenized gold,
that stress concerns custody/issuer failure, not a claim that physical gold's
market price necessarily falls to zero.

**History-implied fallback, December 15, 2026:** When a held class lacks a
supported benchmark, that class uses its own holdings' backcast series:
annualized drift and volatility from daily log returns over the fetched price
window (up to 365 days, minimum 30 daily returns), shown as "history-implied"
and not as a class benchmark. The simulation resolves parameters per asset
class (benchmark where loaded, history-implied otherwise), weights class
expected returns by allocation, and takes portfolio volatility from the whole
backcast series; the arithmetic annual return conversion preserves the mean log
drift instead of double-subtracting variance. It is a recent-history
extrapolation, not a forecast; recency and survivorship bias apply and no
class-level return parameter is supplied. History-implied classes contribute
their observed volatility only (capped at 150%/yr) with **zero median log drift**
— a short observed window is not extrapolated into permanent growth or decline.
Benchmark-supported classes keep their benchmark drift, and the portfolio
annual return is rebuilt from the allocation-weighted log drift so simulator
volatility drag is not double-counted.

**Monthly class proxies, December 15, 2026:** `cryptoLarge` and `cryptoEtf`
use an equal-weight monthly-rebalanced basket of 26 major crypto assets
(Yahoo Finance monthly closes, 2014-10 to 2026-11; constituents enter as data
starts, faded assets included, delisted coins still excluded) as a limited
proxy; CMC20 itself has only about one year of data. `cryptoMid`, `cryptoSmall`
and `cryptoMicro` use pooled individual-coin monthly windows from current
cap-band samples (CoinGecko Pro, 2013-2026; faded/failed assets curated, no
delisting-completed cohort). `equityMid` uses IJH adjusted close (S&P MidCap
400 ETF, 2000-06 to 2026-11) and `leveraged` uses an equal-weight
monthly-rebalanced basket of TQQQ/SQQQ/UPRO/SPXU (2010-03 to 2026-11, kept out
of the simulation). The catalog is seeded into `asset_class_research`,
`asset_class_horizons` and `asset_classifications` and served by
`GET /v1/insight/classification` (Research v1). Details and limits are in the
companion [holding-period report](horizon-dependent-returns.md).

**Crypto index ETFs, December 15, 2026:** Crypto index tokens such as CMC20
(CoinMarketCap 20 Index) are classified in a separate `Crypto ETFs` bucket and
`cryptoEtf` class, not in equity ETFs. The wrapper is a fund over crypto
exposure; the taxonomy still separates exposure from wrapper (§II.A). No
crypto class benchmark is loaded; simulation uses the holding's own price
history as above.

**Explore metadata integration, December 15, 2026:** The wallet now has a
read-only Explore catalog using CoinGecko's market, category, search and coin
metadata endpoints [25]. Verified category identifiers at this date are
`xstocks-ecosystem`, `tokenized-stock`, and
`tokenized-exchange-traded-funds-etfs`. Category membership is provider metadata,
not proof of eligibility, reserves, legal enforceability or a risk rating.
CoinGecko's token market capitalization must not become the underlying company's
capitalization in the size taxonomy above. Current market changes are not a
user's PnL and cannot calibrate the paper's long-horizon loss distributions.

The xStocks public asset metadata endpoint exposes instrument identifiers,
underlying references and per-chain deployments [26]. For a CoinGecko xStocks
entry, issuer enrichment requires a matching CoinGecko ID or matching contract
on the same mapped chain; ticker similarity alone is insufficient. Solana
addresses remain case-sensitive. Missing/mismatched issuer metadata stays
unverified, without preventing the provider's catalog entry from being visible.
The official public endpoint was successfully read without a key at verification
time; no issuance, redemption, RFQ or trading integration is implemented.
Displayed issuer matches are metadata matches, not independent collateral audits.
The FAQ's tracker-certificate and shareholder-rights distinctions still apply [12].

Catalog pages are cached and loaded on demand, not an import of every CoinGecko
endpoint or a copy of its entire database. Gainers/losers rank only the loaded
subset by 24h price change, explicitly labeled; no global ranking or personal
profit claim is made. Details: [Explore implementation](../EXPLORE.md).

Maintenance rule: update this canonical manuscript in the same task whenever
Insight research, benchmarks, risk bands or classification methodology change.
Include dated primary references, evidence limitations and implementation
status; supporting reports must not silently replace the canonical update.
This is change-driven maintenance, not automatic monitoring of new publications.

## References

[1] P. Artzner, F. Delbaen, J.-M. Eber, and D. Heath, “Coherent measures of risk,” *Mathematical Finance*, vol. 9, no. 3, pp. 203–228, 1999, doi: [10.1111/1467-9965.00068](https://doi.org/10.1111/1467-9965.00068). [Publisher record](https://onlinelibrary.wiley.com/doi/10.1111/1467-9965.00068).

[2] C. Acerbi and D. Tasche, “Expected shortfall: A natural coherent alternative to value at risk,” *Economic Notes*, vol. 31, no. 2, pp. 379–388, 2002, doi: [10.1111/1468-0300.00091](https://doi.org/10.1111/1468-0300.00091). [Publisher manuscript](https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/1468-0300.00091).

[3] Y. Amihud, “Illiquidity and stock returns: Cross-section and time-series effects,” *Journal of Financial Markets*, vol. 5, no. 1, pp. 31–56, 2002, doi: [10.1016/S1386-4181(01)00024-6](https://doi.org/10.1016/S1386-4181%2801%2900024-6). [Publisher record](https://www.sciencedirect.com/science/article/pii/S1386418101000246).

[4] A. Chekhlov, S. Uryasev, and M. Zabarankin, “Drawdown measure in portfolio optimization,” *International Journal of Theoretical and Applied Finance*, vol. 8, no. 1, pp. 13–58, 2005, doi: [10.1142/S0219024905002767](https://doi.org/10.1142/S0219024905002767). [Author publication record](https://personal.stevens.edu/~mzabaran/).

[5] Y. Liu, A. Tsyvinski, and X. Wu, “Common risk factors in cryptocurrency,” *The Journal of Finance*, vol. 77, no. 2, pp. 1133–1177, 2022, doi: [10.1111/jofi.13119](https://doi.org/10.1111/jofi.13119). [Publisher record](https://onlinelibrary.wiley.com/doi/10.1111/jofi.13119).

[6] A. Kosse, M. Glowka, I. Mattei, and T. Rice, “Will the real stablecoin please stand up?,” Bank for International Settlements, *BIS Papers*, no. 141, Nov. 2023. [Online]. Available: [Official BIS publication](https://www.bis.org/publications/paper-141-will-real-stablecoin-please-stand-up). Accessed: Dec. 5, 2026. No DOI stated on the consulted official record.

[7] S&P Global Ratings, “Analytical approach: Stablecoin stability assessments,” official methodology, n.d. [Online]. Available: [Analytical approach](https://www.spglobal.com/ratings/en/regulatory/article/analytical-approach-stablecoin-stability-assessments-s12897686) and [official framework overview](https://www.spglobal.com/ratings/en/products/stablecoin-assessments). Accessed: Dec. 5, 2026. The overview was readable; the linked detailed methodology returned limited readable content. Claims here are restricted to the accessible overview. No DOI stated.

[8] European Commission, “Commission Delegated Regulation (EU) 2017/653 of 8 March 2017,” *Official Journal of the European Union*, L 100, pp. 1–52, Apr. 12, 2017, Annex II. [Online]. Available: [Official 2017 text](https://eur-lex.europa.eu/eli/reg_del/2017/653/2017-04-12/eng/pdf). Accessed: Dec. 5, 2026. Historical methodological comparator; subsequent amendments are not analyzed here. No DOI used.

[9] H. Markowitz, “Portfolio selection,” *The Journal of Finance*, vol. 7, no. 1, pp. 77–91, 1952, doi: [10.1111/j.1540-6261.1952.tb01525.x](https://doi.org/10.1111/j.1540-6261.1952.tb01525.x). [Publisher record](https://onlinelibrary.wiley.com/doi/abs/10.1111/j.1540-6261.1952.tb01525.x).

[10] D. N. Politis and J. P. Romano, “The stationary bootstrap,” *Journal of the American Statistical Association*, vol. 89, no. 428, pp. 1303–1313, 1994, doi: [10.1080/01621459.1994.10476870](https://doi.org/10.1080/01621459.1994.10476870). [Author publication record](https://mathweb.ucsd.edu/~politis/DPpublication.html).

[11] T. Fissler and J. F. Ziegel, “Higher order elicitability and Osband’s principle,” *The Annals of Statistics*, vol. 44, no. 4, pp. 1680–1707, 2016, doi: [10.1214/16-AOS1439](https://doi.org/10.1214/16-AOS1439). [Author-deposited manuscript and journal metadata](https://arxiv.org/abs/1503.08123). [Authors' correction supplement](https://arxiv.org/abs/1901.08826).

[12] xStocks, “Frequently asked questions,” *xStocks Docs*, n.d. [Online]. Available: [Official issuer documentation](https://docs.xstocks.fi/docs/frequently-asked-questions). Accessed: Dec. 5, 2026. Mutable issuer disclosure; not independent reserve assurance. No DOI stated.


[13] European Commission, “Commission Delegated Regulation (EU) 2017/653,” consolidated text dated January 1, 2023, Article 3 and Annexes II–III. [Official consolidated text](https://eur-lex.europa.eu/eli/reg_del/2017/653/2023-01-01/eng). Accessed December 15, 2026. Comparator only; no claim of current compliance or exhaustive legal review.

[14] W3C WAI, “Understanding WCAG 2.2 SC 1.4.1: Use of Color.” [Official guidance](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html). Accessed December 15, 2026.

[15] W3C WAI, “Understanding WCAG 2.2 SC 1.4.3: Contrast (Minimum).” [Official guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Accessed December 15, 2026.

[16] A. Damodaran, “Historical Returns on Stocks, Bonds and Bills,” NYU Stern, January 2026 update. [Original dataset](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html). Retrieved December 15, 2026; actual rows through 2025 despite the older page heading. Companion report documents our derived statistics and sample restrictions.

[17] C. B. Erb and C. R. Harvey, “The Golden Dilemma,” Financial Analysts Journal, vol. 69, no. 4, 2013; NBER WP 18706. [Working-paper DOI](https://doi.org/10.3386/w18706), [published paper, author-hosted](https://people.duke.edu/~charvey/Research/Published_Papers/P113_The_golden_dilemma.pdf). Reviewed December 15, 2026.

[18] H. Bessembinder, “Do stocks outperform Treasury bills?” Journal of Financial Economics, 2018. [Author's university research page and data](https://wpcarey.asu.edu/department-finance/faculty-research/do-stocks-outperform-treasury-bills). Reviewed December 15, 2026.

[19] M. Ammann, L. Liebi, T. Burdorf and S. Stöckl, “Survivorship and Delisting Bias in Cryptocurrency Markets,” working paper. [Author's paper page](https://www.sebastianstoeckl.com/publications/wp2022_liebi_survivorship/). Reviewed December 15, 2026; working-paper status retained.

[20] SEC/FINRA, “Leveraged and Inverse ETFs: Specialized Products with Extra Risks for Buy-and-Hold Investors,” August 18, 2009. [Primary investor alert](https://www.sec.gov/files/investor/pubs/leveragedetfs-alert.htm). Reviewed December 15, 2026.

[21] SEC, “Corporate Bankruptcy.” [Primary investor guide](https://www.sec.gov/files/investor/pubs/bankrupt.htm). Reviewed December 15, 2026.

[22] A. Kosse, M. Glowka, I. Mattei and T. Rice, “Will the real stablecoin please stand up?” BIS Papers 141, November 2023. [Original study](https://www.bis.org/publications/paper-141-will-real-stablecoin-please-stand-up). Reviewed December 15, 2026. Complements the existing stablecoin references; not a source for preset 1–10 ratings.


[23] ProShares, “TQQQ — UltraPro QQQ,” issuer fund page, investment objective and daily-target disclosure. [Official fund page](https://www.proshares.com/our-etfs/leveraged-and-inverse/tqqq). Verified December 15, 2026. +3x daily Nasdaq-100 objective before fees/expenses; not a multi-year performance guarantee.

[24] ProShares, “SQQQ — UltraPro Short QQQ,” issuer fund page, investment objective and daily-target disclosure. [Official fund page](https://www.proshares.com/our-etfs/leveraged-and-inverse/sqqq). Verified December 15, 2026. -3x daily Nasdaq-100 objective before fees/expenses; not a multi-year performance guarantee.


[25] CoinGecko, “Coins List with Market Data,” “Coin Data by ID,” and “Search Queries,” official API documentation. [Market pages](https://docs.coingecko.com/reference/coins-markets), [asset metadata](https://docs.coingecko.com/reference/coins-id), [search](https://docs.coingecko.com/reference/search-data). Reviewed December 15, 2026; category IDs additionally verified via the live public `/coins/categories/list` API and an xStocks market request. This is market-data metadata, not an independent asset taxonomy or rating.

[26] xStocks, “Assets,” public API v2 and developer documentation. [API contract](https://docs.xstocks.fi/apis/openapi/assets), [integrator guide](https://docs.xstocks.fi/developers). Reviewed and public read verified December 15, 2026. Underlying identifiers and deployment metadata are issuer statements, not independently verified reserves.

**Blueprint target mix, December 23, 2026:** Insight's plan is exposed as a
Blueprint watchlist of target tokens and percentages. Automatic mode follows
the user-set risk-profile level (1–10 half-steps) and its class target presets.
In optional Manual mode the user picks tokens and target percentages; those
percentages drive the allocation target hatch and the rebalance bucket shares
(normalized to 100%), and the displayed risk profile is the percentage-weighted
mean of the picked tokens' class presets, clamped to 1–10 on the half-step grid.
Average of ordinal presets is an internal planning product policy, not the
validated portfolio market assessment of §VII and not Equation (10) instrument
aggregation; unrated tokens are excluded from the mean.