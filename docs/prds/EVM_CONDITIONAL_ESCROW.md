# PRD — EVM Conditional Escrow (BNB first)

**Status:** Proposed — design only. No contract, deployment or production change
is authorized by this document.

**Date:** 2026-12-22

**Scope:** EVM-only escrow for conditional payments, starting on BNB Chain.
Separate from [Agent Payments](AGENT_PAYMENTS.md); Agent Payments remains the
direct-payment path through NEAR Intents.

## 1. Objective

Let two parties lock funds in a single-chain escrow that releases to the
recipient when a declared condition is met, or refunds to the payer when it is
not (expiry, rejection or dispute).

Direct payments stay on NEAR Intents. Escrow is only for cases where funds must
be committed before the outcome is known:

- marketplace / delivery (release on confirmed handover)
- freelance milestone (release on approval)
- conditional transfer with a resolver (e.g. price condition at a set time)
- pre-order / deposit with an expiry

First target: **BNB Chain** only (`eip155:56`). Local anvil and BNB testnet
(chain 97) for development. No Solana, no other EVM chains, no cross-chain
payout in v1.

## 2. Non-goals (v1)

- Shared liquidity pool or custody account. Escrow is per agreement.
- Cross-chain release via NEAR Intents. Payout is a plain single-chain transfer.
- Autonomous agent spending. PeridotID still requires user approval to fund an
  escrow; no session keys or allowances.
- Fiat, payroll batches, arbitrary calldata execution.
- Chains without EVM smart-contract support, including Solana.
- Token swaps inside escrow. Deposit and release use the same whitelisted token.

## 3. Trust model (explicit)

The audited base is OpenZeppelin `Escrow.sol` (MIT), inherited by our own
contract. Audited base does not cover our extension: factory, resolver,
expiry/dispute wiring and deployment still require review and audit before
mainnet.

Trusted actors:

- **Resolver** — addresses allowed to mark a condition as met (release). The
  condition source is off-chain (price API, delivery confirmation, counterparty
  acceptance). Resolver can be a backend key, an arbiter address, or both.
- **Arbiter** — resolves disputes between payer and recipient. Must be named
  before a deal is funded; UI states who it is and that it can decide outcome.
- **Payer** — funds the escrow and is the only refund destination.
- **Recipient** — receives release payout.

The contract never custodies keys and never trusts caller-supplied terms after
funding: asset, amounts, parties, expiry, resolver and arbiter are fixed at
deposit.

## 4. Flow

1. Payer creates a deal via the factory (or a pre-signed deal link). Terms:
   token, amount, recipient, resolver, arbiter, expiry, condition text/hash.
2. Payer funds the escrow from a PeridotID EVM smart account or a linked
   external wallet. Deposit is a single token transfer; no approval-based pull
   unless the token requires it.
3. Funds are locked. Neither payer nor recipient can withdraw unilaterally.
4. Outcomes:
   - **Release** — resolver (or arbiter) calls release; funds go to recipient.
     Platform fee, if any, is deducted here.
   - **Refund** — condition not met by expiry, or resolver/arbiter rejects;
     funds return to payer. No platform fee.
   - **Dispute** — either party opens a dispute before expiry; arbiter decides
     release, refund or split.
5. Every state transition emits an event; backend indexes events and shows
   status in the wallet. Reads are reconcilable on-chain without trusting the
   backend.

## 5. Contract design

- Inherit OpenZeppelin `Escrow`; one escrow instance per deal created by a
  factory. Keep the extension minimal: whitelist token, immutable terms,
  resolver/arbiter role, expiry, dispute window, fee bps on release, fee
  recipient, reentrancy guards, safe ERC-20 handling.
- Chain allowlist enforced off-chain in the API/wallet (BNB only) and
  on-chain factory deployment per chain.
- Token whitelist starts with BNB-chain USDC/USDT. Native BNB optional only if
  wrapped and accounted explicitly.
- Amounts in base units; no floating point.
- Resolver/arbiter changes only before funding.
- Fee: platform fee bps capped at a code constant, taken on release only.
  Estimate gas cost and document minimum sensible deposit.

## 6. PeridotID integration

- Wallet/API: create deal, list deals for a PID, show terms, resolver identity,
  arbiter identity, expiry and status.
- Funding: user approves and signs the deposit through the existing EVM smart
  account or external wallet path. No change to signing authority.
- Contracts belong in `contracts/evm`; chain adapters follow the existing
  web3.js layering rule (`packages/core`, `packages/solana` only import
  `@solana/web3.js`; EVM contracts are Foundry).
- Backend never holds funds. Resolver/arbiter keys live server-side in
  Infisical and are documented as a trust assumption.
- Network mode (mainnet/testnet) follows `docs/NETWORK_MODES.md`.

## 7. Phases

1. **Local:** contract + factory + tests on anvil. Unit, fuzz and invariant
   tests for release, refund, expiry, dispute, fee, reentrancy, unauthorized
   callers.
2. **BNB testnet (97):** deploy, wire wallet/API in testnet mode, run E2E with
   PeridotID smart account and external wallet; deliberately exercise refund
   and dispute.
3. **Audit:** independent review of escrow extension, factory, resolver/dispute
   flow and deployment scripts.
4. **BNB mainnet (56):** small caps and token whitelist first; publish resolver
   and arbiter keys, fee, limits and dispute policy.

## 8. Open questions

- Who operates the resolver and arbiter at launch, and what is the appeal
  policy?
- Dispute fee or bond to deter spam disputes?
- Is split settlement needed in v1 or only release/refund?
- Platform fee value and whether payouts later route through NEAR Intents.
- User-facing condition wording and how the condition evidence is attached.
