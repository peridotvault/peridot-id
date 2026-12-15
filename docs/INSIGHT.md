# Insight model and catalog

Current research, sources, empirical calculations, reproducibility and limitations:
[Holding-period returns and permanent-loss evidence](research/horizon-dependent-returns.md).
The original [cross-asset methodology proposal](research/cross-asset-risk-classification-and-scoring.md)
remains an unvalidated, separate research design.

The classification page `/insight/classification` lists historical holding-period
P10–P90 ranges for supported benchmark proxies. Clicking a row opens research,
loss frequencies, source links and the registered/held coin list. Drawer selection
lives in `?class=`; browser Back closes it. Missing return evidence is distinct
from missing classification metadata. Ordinal 1–10 scores remain internal presets.

The previous fixed positive crypto return assumptions have been removed. Crypto,
unmatched mid-cap and leveraged/inverse returns are not estimated without an
appropriate dataset. Passive stablecoin yield is zero, separately from depeg risk.
Zero-recovery failure stress is separate from lognormal simulation.

Class size still uses current nonstale circulating cap for crypto and underlying
company cap for equity, never FDV or token cap as a substitute. Stock company
metadata is not currently supplied by the wallet quote. Unknown metadata remains
unclassified. Curated symbol/name detection is not a verified instrument registry.

Simulation reads class benchmark inputs, not each holding's price history.
Only the green holdings backcast uses individual history through the existing
API/cache. It values today's quantities at historical prices, not past balances.
Long explanations live in shared InfoPopover; dialogs use the existing BottomSheet.

Relevant files: `assetStandards.ts`, `horizonEvidence.ts`, `annualBenchmarks.ts`,
`AssetStandards.tsx`, `ClassResearch.tsx` under `apps/wallet/src/feat/chain/`.
Tests: `apps/wallet/test/{assetStandards,horizonEvidence,insight*}.test.mjs`.
