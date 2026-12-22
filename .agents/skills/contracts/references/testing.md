# Contract testing and completion checks

Use each chain's native test runner and keep test ownership visible.

## Test placement

- EVM (Foundry): mirror `src/<product>/` under `test/<product>/`; `test/shared/` for shared-only tests. Do not put `*.t.sol` under `src/`.
- SVM (Rust/SBF): use crate unit tests and workspace/wrapper `tests/`; integration scripts live at the chain root (for example `tests/integration.mjs`). Test-only programs/crates stay outside product source.
- Stellar: use the crate's native test suite; contract test snapshots and fixtures stay with that contract crate.

## Required checks per chain

- EVM: `forge build`, `forge test --root contracts/evm` (or the chain's Foundry root), plus formatting/lint if configured.
- SVM: build with the repository's pinned `cargo build-sbf` toolchain and run `cargo test`; integration scripts require the configured validator/program id.
- Stellar: run the repository's Soroban build and test commands for each affected crate.
- Repository-level: run any architecture/CI checks the repository defines. This skill does not ship an executable validator; use the chain toolchains and manual review for the boundaries in `references/boundaries.md`.

## Completion report

Report the exact commands run, pass/fail results, and checks that could not run (for example missing validator, authority key, or toolchain). Never claim an unrun check passed. When tests fail, report the failure rather than masking it with a narrower command.
