# Contract boundaries

Ownership is visible in every path and import.

## Dependency direction

```text
product contract -> product internal library/interfaces -> shared/ -> external dependencies
```

- Products never import another product.
- `shared/` never imports a product and stays generic; it cannot own product business rules, product storage layouts, or product state.
- `shared/` only contains code used by at least two products in the same chain. Single-consumer helpers belong in that product's folder.
- No catch-all `utils/`, `common/`, `helpers/`, or `misc/` inside a product. Name a helper for its domain and put it in the product folder; promote it to `shared/` only on a second real consumer.
- Cross-chain source sharing is forbidden: Solidity, Rust/SVM, and Stellar code have different compilers, runtimes, and ABI/account models. Share constants, domains, and generated client data through the repository's shared package instead.

## Chain-specific notes

- EVM: keep product interfaces and libraries inside `src/<product>/`; vendored third-party sources stay in `lib/`; deployment scripts do not import product internals beyond public deploy interfaces.
- SVM: a shared on-chain crate is a Cargo workspace library crate imported by >=2 product crates; keep instruction parsing, fee, and PDA helpers in the product crate unless a second product needs them. Product crates do not depend on one another. Test-only crates are excluded from product dependency graphs.
- Stellar: each contract crate owns its own source; create a shared crate only when two contract crates import it.
- Tests may import product and `shared/` code; product code never imports test code.

## Review checklist

- Can each contract file be assigned to exactly one product or to `shared/` by a real second consumer?
- Does every product import only itself, `shared/`, and external dependencies?
- Are utility/helper folders absent from product trees?
- Do chain roots avoid cross-chain source imports?
