# PeridotEscrow EVM audit — 2026-12-22

Status: source audit of the working tree at `41cfcc35` plus the uncommitted
1% fee change (`PeridotEscrow.sol`, `PeridotEscrow.t.sol`, `contracts/evm/README.md`).
Scope: `contracts/evm/src/escrow/PeridotEscrow.sol`,
`contracts/evm/src/escrow/IERC20Escrow.sol`,
`contracts/evm/test/escrow/PeridotEscrow.t.sol`, and the escrow section of
`contracts/evm/README.md`. No deployed instance or deployment configuration was
in scope. No target source was modified by this audit.

## Verdict

No critical or high exploitable theft path was found for native ETH or standard,
non-rebasing ERC-20 tokens. Access control, state transitions, CEI ordering, the
reentrancy lock, and fee/refund separation hold for the tested flows. The
contract is **not production-ready**: there are two concrete hardening items,
several deployment/token-compatibility risks that require validation, and the
test/deployment/audit work in the readiness plan remains.

## Findings

### E1 — Confirmed (low): fee multiplication can overflow and lock settlement

`PeridotEscrow.sol:216` computes `fee = (amount * FEE_BPS) / BPS_DENOMINATOR`.
Solidity 0.8 checked arithmetic reverts when `amount * 100` exceeds
`type(uint256).max`, i.e. for `amount > floor((2^256 - 1) / 100)`.

Trace: `createEscrow` accepts `amount` at `:106` and funds it at `:110-119`; a
token that permits such a balance can create an escrow. `release` (`:164`) and
`claim` (`:181`) call `_settle(..., true)` and revert with arithmetic overflow
before any payout. `refund` uses `chargeFee = false` and still works while the
state/rules permit refund; an accepted escrow with
`expiryOutcome = PayBeneficiary` and no refund rule has no recovery path.

Impact is limited to exotic tokens/amounts (no practical native coin amount);
standard tokens with realistic supplies cannot reach the threshold. Likelihood
is low; impact for an affected escrow is permanent lock, so severity low.
Fix:

```solidity
fee = chargeFee
    ? (amount / BPS_DENOMINATOR) * FEE_BPS
        + ((amount % BPS_DENOMINATOR) * FEE_BPS) / BPS_DENOMINATOR
    : 0;
```

Add a fuzz test covering `type(uint256).max` and boundary amounts. This is the
only arithmetic-math change required for the current 100 bps constant.

### E2 — Needs deployment validation: immutable `feeRecipient` can brick payouts

`PeridotEscrow.sol:86-89` only rejects `address(0)` for `feeRecipient`. On
`release`/`claim`, `_settle` transfers the beneficiary net first (`:220`/`:227`)
and then calls/transfers the fee to `feeRecipient` (`:222-225`/`:228-230`).

If `feeRecipient` is a contract that rejects native ETH, native payouts revert
at the fee call. If `feeRecipient` is blacklisted/paused by an ERC-20, token
payouts revert. The whole transaction rolls back, so funds are not partially
lost, but an `Active` escrow with `expiryOutcome = PayBeneficiary`,
`claimBeforeExpiry = false` and no refund rule can stay permanently unsettled.
`feeRecipient` is immutable, so this cannot be fixed after deployment.

Validation plan (deployment): deploy with a Safe/multisig or verified receiver;
send 1 wei of native + 1 unit of every supported ERC-20 to that receiver; check
the receiver has a payable native path and the token does not blacklist it.
Also reject `feeRecipient_ == address(this)` in the constructor and emit the
recipient in deployment records/UI. Durable hardening: accrue fees in pull-based
accounting (`feeOwed[token]`) and collect separately, so fee transfer cannot
block principal settlement; add a test where the fee transfer reverts.

### E3 — Needs deployment/token validation: arbitrary ERC-20 can cause shared shortfall

`createEscrow` accepts any contract address as `token` (`:112-119`). The
funding check rejects only an immediate balance delta mismatch (fee-on-transfer
at funding time); it does not restrict the token implementation. Later, one
global contract balance holds all escrows for that token (`:84`, `:216-230`).

A token that becomes paused, blacklists the beneficiary or fee recipient,
upgrades to fee-on-transfer, or negatively rebases can make payouts revert or
leave the contract short of its aggregate liabilities. Because escrows of the
same token share the singleton balance, one escrow can consume what remains
and later escrows become stuck. Positive rebase creates unaccounted surplus
with no rescue path.

Validation/product plan: use an off-chain/on-chain supported-token allowlist for
standard fixed-balance ERC-20s (audited USDC/USDT/DAI etc.), hide unsupported
tokens in API/UI, and add mock tests for pause, blacklist, rebase and
fee-on-transfer-on-payout. If arbitrary tokens must be supported, document the
risk and add per-token accounting/invariants.

### E4 — Confirmed (low/informational): beneficiary/feeRecipient footing

`createEscrow` rejects `beneficiary == address(0)` and
`beneficiary == msg.sender` (`:105`) but not `beneficiary == address(this)`.
Native payout to the escrow calls a contract with no `receive()` (`:220`) and
reverts; an ERC-20 self-transfer may return success without moving net funds,
after which the escrow is marked `Settled` and the net stays in the contract.
The constructor also accepts `feeRecipient_ == address(this)`.

A chosen beneficiary contract that rejects native ETH (`receive` reverts, no
payable fallback, or gas-consuming fallback) likewise makes every native
`release`/`claim` revert; a `refundBeforeExpiry=false, expiryOutcome=PayBeneficiary`
Active escrow is then stuck. This is usually a depositor config footgun, but an
integration risk if arbitrary smart-account contracts are assumed payable.
Native beneficiaries must be EOAs or payable contracts. Fix checks
`beneficiary != address(this)` in `createEscrow` and
`feeRecipient_ != address(this)` in the constructor; durable fix for arbitrary
contracts would be pull-based withdrawal accounting.

### E5 — Informational: rounding/fee-policy trade-offs

- `amount * 100 / 10_000` floors. Amounts below 100 base units pay zero fee;
  splitting an escrow into sub-100-unit escrows can avoid fee at the cost of
  gas and extra transactions. This is the explicit no-minimum policy; monitor
  and document it.
- `refund` is intentionally fee-free; a rule set with only a refund path can
  avoid the payout fee. That is a bilateral product decision, not a code bug.
- `feeRecipient` is immutable and fee has no admin setter; changing the rate or
  recipient requires a new deployment. Do not describe the contract as
  "non-custodial" in user-facing docs: the singleton contract holds the funds,
  even though no admin can withdraw them.

## Checked and sound

- Access control: only depositor can `release`/`refund`; only beneficiary can
  `accept`/`claim`; stranger paths tested; nonexistent id (default state) has
  no zero-sender path.
- State machine: `Open -> Active` before deadline, `Open/Active -> Settled`
  terminal; conflicting `claimBeforeExpiry && refundBeforeExpiry` rejected;
  before/after-deadline outcomes are deterministic.
- Reentrancy/CEI: state set before native/token transfers; `nonReentrant` on
  create/release/claim/refund; reentrant beneficiary cannot double-claim;
  `accept` makes no external call and is state-checked; failed native payout
  rolls back and leaves escrow unsettled.
- Token calls: low-level return handling accepts standard bools and empty-return
  tokens, rejects false/short data; funding rejects fee-on-transfer by balance
  delta; false-return token rejected.
- Fee flow: 1% (`FEE_BPS = 100`) charged only on beneficiary payouts; gross
  `amount` = net + fee; dust fee zero; refunds fee-free; zero feeRecipient
  rejected; event includes fee.
- Existing tests: `forge test --root contracts/evm` passes 132/132 (21 escrow
  tests, including native/ERC-20, fee, dust, refund-free, conflicts, reentrancy,
  failed payout). Independent second-pass audit agreed with the findings and
  added payout-token no-op/upgrade and non-payable-beneficiary cases; no
  critical/high theft path found.

## Gaps before production

1. Add invariant/fuzz tests: per-token solvency (`balance >= sum(unsettled
   amount)`), max amount, multiple escrows, feeRecipient native/ERC20 failure,
   pause/blacklist/rebase/outgoing-fee-on-transfer token mocks, no-return and
   malformed token return data, ERC20 callback reentrancy, self-address and
   non-payable-beneficiary cases; run gas/coverage report.
2. Add a deploy script/config for constructor `feeRecipient`, verify source on
   explorer, and use a Safe/multisig receiver with a native/token smoke transfer.
3. Restrict supported ERC-20 tokens in API/UI and show 1% fee + net payout +
   `feeRecipient` before signing.
4. Independent external audit and testnet dry-run before mainnet; no admin
   rescue/upgrade path means a deployment bug is irreversible.
