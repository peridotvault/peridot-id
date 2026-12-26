# Peridot MCP Canister (Phase 2 — ANT-830: Mintlify-sourced index)

Rust ICP canister exposing **four read-only MCP tools** over
**Streamable HTTP (MCP 2025-11-25, JSON response mode, stateless)** at
`POST /mcp`: `search_docs`, `get_integration_guide`, `get_example`,
`get_sdk_reference`.

Parent research: ANT-841 (handoff — update-call-only `/mcp`, no
`ic-http-certification` tree for the dynamic endpoint). Phase 1 build:
ANT-845 (4-tool surface over baked stub datasets, PR #154). Phase 2
(ANT-850, this change): the stub datasets are replaced by a committed
generated index built offline from the in-repo Mintlify tree
(`apps/docs/`); every tool response carries additive `source: {url, rev}`
attribution. Frozen limits, protocol version, and tool names are unchanged.

## Docs sync pipeline (Phase 2)

The canister serves a **committed generated artifact** — no network fetch,
no HTTPS outcalls, no timers on the request path. The static invariants are
enforced in CI by the `static invariants` step in `.github/workflows/mcp.yml`
(greps for `http_request_outcall` / `management_canister` / `set_timer`), see
`docs/sync-notes.md`.

```bash
# from apps/mcp/
./scripts/sync-docs          # regenerate src/generated_docs.rs + src/generated_docs.meta.json
./scripts/sync-docs --check  # fail loudly on drift (CI runs this)
cargo test -p peridot_id_mcp    # 72 tests (59 unit + 13 integration), must be green
```

Inputs: `apps/docs/*.mdx` (13 root pages) + `apps/docs/api/overview.mdx` (14
nav pages → 16 guide topics incl. the two frozen aliases) +
`apps/docs/openapi.yaml` + `apps/docs/docs.json` (canonical slug list) +
`packages/{sdk-js,solana,evm}/package.json` + package `src/` (versions +
export grounding for `get_sdk_reference`).
Output: `src/generated_docs.rs` (258 search entries + 16 guides +
8 verbatim examples + 3 SDK modules / 44 symbols, 226,950 B ≈ 222 KiB;
budget ≤ 256 KiB) plus `src/generated_docs.meta.json` (`sourceSha`,
`contentHash`, `entryCounts`, `builtAt`). Regeneration is deterministic and
byte-identical; `--check` compares the `.rs` bytes plus the meta
hash/counts (only `builtAt` differs).

Design decision (spec open question 1): **generated Rust module**, not
JSON + `include_str!` — zero runtime parse cost, smaller wasm (no JSON
parser on the hot path), and the Rust compiler type-checks the index
shape. OpenAPI `operationId`s do not exist in `openapi.yaml` today, so
`openapi.yaml` feeds `search_docs` only (spec open question 3).
`get_sdk_reference` module versions come from `packages/*/package.json` and
its symbols are the real exports of `packages/{solana,evm}/src/index.ts`
(declaration signatures/docs from source; `pid-sdk-js` keeps the documented
client methods from `sdk.mdx`, verified against `packages/sdk-js/src`). Frozen
`payments`/`wallet` topics resolve as documented aliases (`fiat`,
`embed-wallet` — spec open question 2: `docs.json` has no such slugs).

## Layout

```text
apps/mcp/
├── Cargo.toml          # cdylib crate `peridot_id_mcp` (ic-cdk 0.20.3, ic-http-certification 4.0.1)
├── dfx.json            # standalone canister `peridot_id_mcp` (see "dfx.json placement" below)
├── rust-toolchain.toml # pinned Rust 1.94.0 + wasm32 target
├── docs/
│   ├── sync-notes.md   # baked-index contract + future sync-job rules
│   ├── cycles-report.md# Phase 3 cycles benchmark (historical snapshot)
│   └── topup-runbook.md# production deploy, upgrades, monitoring + top-up records
├── scripts/
│   └── sync-docs       # offline docs → generated index (stdlib Python)
├── src/
│   ├── lib.rs          # query/update entry points, http_request dispatch
│   ├── protocol.rs     # JSON-RPC + MCP types/dispatch (pure, unit-tested)
│   ├── tools.rs        # tool types, ranking, lookups over the generated index
│   ├── http.rs         # candid HTTP types, routing, header contract, certification
│   ├── generated_docs.rs        # generated index (DO NOT EDIT)
│   ├── generated_docs.meta.json # generated counts/hashes/rev
│   └── peridot_id_mcp.did # committed candid; CI-guarded by did_consistency_tests
├── tests/mcp_tests.rs  # handshake + 4-tool end-to-end dispatcher tests
└── README.md
```

`dfx.json` placement: the repo has no root `dfx.json` and `apps/*` are
independent Node apps, so `apps/mcp/dfx.json` is standalone. Revisit if a
repo-wide `dfx.json` appears (Phase 3+).

## Prerequisites

- Rust **1.94.0** pinned in `rust-toolchain.toml` (CI installs the same
  version and target); `Cargo.toml` declares `rust-version = "1.88"` (MSRV
  floor for the ic-cdk 0.20 line). `rustup target add wasm32-unknown-unknown`
  for canister builds.
- `dfx` 0.29+ for the local replica loop (CI pins 0.29.2).

## Local dev / test loop

```bash
# from apps/mcp/
cargo test -p peridot_id_mcp            # 72 tests (59 unit + 13 integration), must be green

dfx start --background               # local replica + HTTP gateway
rustup target add wasm32-unknown-unknown
dfx deploy                           # builds the wasm, installs peridot_id_mcp
dfx canister id peridot_id_mcp          # <canister-id> for the URL below

# smoke test through the gateway (initialize -> notifications -> list -> call):
GW=http://uxrrr-q7777-77774-qaaaq-cai.localhost:4943
curl -s -X POST $GW/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"opencode","version":"1.0.0"}}}'
curl -s -o /dev/null -w '%{http_code}\n' -X POST $GW/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'   # expect 202
curl -s -X POST $GW/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'  # 4 tools
curl -s -X POST $GW/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_integration_guide","arguments":{"topic":"wallet"}}}'
curl -s -X POST $GW/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"ping"}'                 # expect {"result":{}}

# certification check: the query path carries v2 certification headers that
# the gateway verifies (a cert-disabled build gets a 503 "response
# verification error" instead of the 405 below).
curl -s -D - -o /dev/null $GW/mcp | grep -i '^IC-Certificate'
# NOTE: POST /mcp content is served through update calls, which are
# consensus-certified at the protocol layer (replicas sign, gateway verifies
# during update polling) and carry no IC-Certificate response headers.
# The GET check above proves the canister's tree certification end to end.
```

## OpenCode client config

```json
{
  "mcp": {
    "peridot-id": {
      "type": "streamable",
      "url": "http://<canister-id>.localhost:4943/mcp"
    }
  }
}
```

Replace `<canister-id>` with `dfx canister id peridot_id_mcp`. OpenCode must
complete initialize → tools/list → tools/call against this URL.

## Certification design (ANT-841 recommended path)

- `POST /mcp` content is served through **`http_request_update`**. Update
  calls are consensus-certified by the protocol (replicas sign, gateway
  verifies against the state-tree certificate). No `ic-http-certification`
  tree is built for dynamic JSON-RPC (ANT-841: open-ended params/ids have no
  finite pre-image, so per-response witnesses are infeasible).
- The `http_request` query path never serves content: `POST /mcp` returns
  `upgrade: true` (gateway re-issues as update); deterministic `405`/`404`
  responses are response-only tree-certified via `ic-http-certification`
  (`init` + `post_upgrade` install the root hash; the query handler attaches
  the v2 `IC-Certificate` header when the gateway supplies a certificate).
  `OPTIONS /mcp` returns a plain CORS preflight (no content, browsers do not
  verify certificates).

## Contract notes (ANT-845)

- `tools/list` returns exactly
  `[get_example, get_integration_guide, get_sdk_reference, search_docs]`
  (lexicographic order), each with `title`, `description`, `inputSchema`.
  `nextCursor` is omitted (single page).
- `initialize` echoes a supported `protocolVersion` (`2025-03-26` /
  `2025-06-18` / `2025-11-25`); for any other string it negotiates
  `protocolVersion: "2025-11-25"` (MCP lifecycle MUST — never an error).
  Missing/non-string `protocolVersion` is `-32602`. Returns
  `capabilities: {"tools": {}}` + `serverInfo`. Never require `2026-07-28`
  (breaks current SDKs).
- `notifications/*` (incl. `notifications/initialized`) → **202**, empty body.
- `ping` → `{"result": {}}`.
- Malformed JSON or an invalid JSON-RPC request (parse error, batch,
  non-object, wrong/missing `jsonrpc`, bad `id`/`method`) → **HTTP 400** with
  a JSON-RPC error body. Valid JSON-RPC method/param errors stay HTTP 200.
- `tools/call`: unknown tool → `-32602` + `data.tool`; unknown tool argument →
  `-32602` (`additionalProperties: false` in schemas); tool-level miss
  (unknown topic/name/module/symbol) → success with `isError: true` (never a
  protocol error); no-match `search_docs` stays success without `isError`.
  Tool schemas advertise the full `enum` lists for `get_integration_guide`
  `topic`/`stack`, `get_example` `name`, and `get_sdk_reference` `module`,
  derived from the generated constants.
- Guides preserve headings and fenced code blocks (full page body, ≤ 14 KiB
  each; a guide over budget truncates explicitly with a `"truncated": true`
  flag and a `…` marker).
- `get_sdk_reference` versions come from each package's `package.json`
  (currently `pid-sdk-js` 1.13.0, `pid-solana` 0.2.1, `pid-evm` 0.2.1) and
  `pid-solana`/`pid-evm` symbols are real package exports, not client methods.
- Transport headers: `Content-Type` media type must be `application/json`
  (parsed before `;`, 400 otherwise); `Accept` must include
  `application/json` or `*/*` when present (SSE-only → 406); unsupported
  `MCP-Protocol-Version` is 400. `Mcp-Session-Id` is ignored on input and
  never emitted. Responses carry `Content-Type: application/json`,
  `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers`
  (the canister emits CORS itself; edge injection is no longer required).
- `OPTIONS /mcp` → 204 + CORS preflight headers. `GET /mcp` → 405 with
  `Allow: POST, OPTIONS`. `GET /.well-known/ic-domains` → 200 `text/plain`
  (`mcp.peridot.id`, tree-certified, for custom-domain ownership; other
  methods 404). Other paths → 404.
- Limits: request ≤ 64 KB (else 413 + `-32602`), response ≤ 32 KB
  (search lists truncate with `"truncated": true`), string args ≤ 500 chars
  (chars, not bytes). Stateless: no batch, no sessions.
- Cycles: see `docs/topup-runbook.md`. Sync rules: see `docs/sync-notes.md`.

## Non-goals (current)

No auth/sessions, no SSE streaming, no batch support, no timers, no
per-request HTTPS outcalls, no in-canister rate limiting (deferred by the
owner; a Cloudflare rate-limit/WAF rule for `mcp.peridot.id/mcp` is also
deferred for now and not implemented — see `docs/topup-runbook.md`).

Historical Phase 1 non-goals that have since shipped: the offline docs sync
script (`scripts/sync-docs`, Phase 2) and the mainnet deploy + cycles
top-up + `mcp.peridot.id` custom-domain cutover (Phase 4, recorded in
`docs/topup-runbook.md`).

## Troubleshooting

- `dfx deploy` fails with candid mismatch: run `cargo test -p peridot_id_mcp`
  and read `did_consistency_tests` output; copy `__export_service()` output
  into `src/peridot_id_mcp.did` verbatim.
- Gateway returns upgrade loops: the query `http_request` must return
  `upgrade: true` with an empty body for `POST /mcp`; content is only served
  from `http_request_update`.
- Missing `IC-Certificate` on direct `dfx canister call`: expected — there is
  no gateway data certificate on direct calls; check via the gateway URL.
- `415/400` on POST: the canister requires the `Content-Type` media type to
  be `application/json` (see "Transport headers" above); MCP clients already
  send it.
- `406` on POST: the `Accept` header must include `application/json` or
  `*/*`; an SSE-only client is rejected because this server is JSON-only.
- OpenAPI spec change: `./scripts/sync-docs` writes `apps/docs/openapi.yaml`
  and stops so the pinned `apps/docs` tree stays clean; commit that copy and
  re-run `./scripts/sync-docs` (2-step, same as docs edits).
