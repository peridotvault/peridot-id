# Contract structure

Chain-first build roots, product folders inside each root, and a narrowly scoped `shared/` folder.

## Canonical layout

```text
contracts/
  evm/                       # one Foundry project (root build)
    foundry.toml
    lib/                     # vendored/ext dependency sources only
    src/
      smart-account/         # product contracts + product-only interfaces/libraries
      escrow/                # second product when it exists
      shared/                # only code imported by >=2 products
    test/
      smart-account/
      escrow/
      shared/
    script/                  # deployment/config entrypoints for this chain
  svm/                       # one Cargo workspace (SBF build)
    Cargo.toml               # workspace members
    smart-account/           # product crate
    escrow/                  # product crate when it exists
    shared/                  # workspace lib crate only when >=2 products import it
    mock-forwarder/          # test-only crate, explicitly named
  stellar/                   # crate/crate root per contract or product
    account/
    factory/
    policy/
  WHITEPAPER.md              # if the repository keeps protocol docs here
  README.md                  # optional map of chains, products, deploy roots
```

## Placement rules

- `contracts/<chain>/` is the build boundary. The chain name matches the repository's existing vocabulary (`evm`, `svm`, `stellar`); do not rename `svm` to `solana` in a codebase that already uses SVM.
- Each chain keeps its native manifest at its own root. EVM uses one `foundry.toml`; SVM uses one workspace `Cargo.toml`; Stellar crates stay at their native crate roots.
- Inside an EVM root, `src/<product>/` owns contract files and product-only helpers. Inside an SVM root, each product is a workspace member crate. Inside Stellar, each contract crate is its own owner.
- `shared/` is created only when a second product imports the code. Move code there when that happens; do not pre-create it.
- Test-only code (mock programs, demo forwarders, fixtures) is named and placed as non-product code (`mock-forwarder/`, `test/`, `tests/`). Never make product source depend on test-only code.
- Stellar's per-contract crates are already product/contract-scoped; do not force a web-style folder tree into them.

## Deploy and docs

- Deployment scripts belong at `contracts/<chain>/script/` (or the chain's native script location) and are shared per chain, not duplicated per product.
- Protocol-level constants that cross chains live outside `contracts/` in the shared package; on-chain source stays chain-specific.
- If an existing project is not yet split this way, move to product folders in one mechanical change when a second product arrives, updating imports and tests together.
