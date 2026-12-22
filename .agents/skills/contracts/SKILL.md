---
name: contracts
description: Apply Arctis Smart Contract Architecture when implementing, refactoring, or reviewing on-chain contracts on EVM, SVM/Solana, Stellar, or other chains. Enforce chain-first build roots, product-owned contract folders, generic shared code, mirrored tests, and chain-native toolchains.
---

# Arctis Smart Contract Architecture

**Chains own build roots. Products own contracts. Shared stays generic.** Apply this skill independently to each chain root; never mix toolchains in one root.

## Before coding

1. Read the repository's `AGENTS.md`, existing `contracts/` layout, per-chain manifests (`foundry.toml`, `Cargo.toml`, Soroban crate config), and build/test commands.
2. Choose the chain root first (`contracts/evm/`, `contracts/svm/`, `contracts/stellar/`), then the owning product folder (`smart-account/`, `escrow/`, ...) or `shared/`. Never create product-first cross-chain trees such as `contracts/escrow/evm/` and `contracts/escrow/svm/`.
3. Read [structure](references/structure.md) for chain roots and product/shared placement, [boundaries](references/boundaries.md) for dependency rules, and [testing](references/testing.md) for test placement and toolchain checks.

## During coding

- One build root per chain. EVM uses one Foundry project per chain root; SVM uses one Cargo workspace per chain root with one crate per product; Stellar uses one crate per contract. Do not duplicate `foundry.toml`/`Cargo.toml` per product.
- A product folder contains only that product's contracts, interfaces, libraries, and internal modules. It never contains generic folders such as `utils/`, `common/`, `helpers/`, or another product's code.
- `shared/` contains only code imported by at least two products in the same chain. If only one product uses it, keep it in that product. A product may import `shared/`, but products never import each other, and `shared/` never imports a product.
- Keep cross-chain constants, domains, ABIs, and generated clients in the repository's shared package (for example `packages/core`), never in a `contracts/common/` folder across toolchains.
- Tests mirror the source owner: `test/<product>/` on EVM, crate/workspace test conventions on SVM and Stellar. Deployment scripts and chain configuration live at the chain root, not inside a product.
- Vendor external dependencies only in the toolchain's native dependency directory (`lib/`, Cargo dependencies). Keep build output (`out/`, `target/`, `cache/`, `broadcast/` except intentional receipts policy) out of source and Git.
- Name test-only contracts and crates explicitly (for example `mock-forwarder/`); they are not products and must not be imported by product source.
- Do not create empty product or `shared/` folders in advance. Add them only when occupied.

## Before completion

Run the affected chain's compile, format/lint, and test commands (Foundry/EVM, `cargo build-sbf`/`cargo test` for SVM, Soroban build/test for Stellar), plus any architecture checks the repository defines. Report commands run, unresolved violations, and checks that could not run. If a request conflicts with these boundaries, explain the conflict and follow the chain-first product/shared layout where possible.
