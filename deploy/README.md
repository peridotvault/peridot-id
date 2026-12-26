# PeridotID VPS deployment

Deploys `api` (NestJS) and `app` (Vite
static build) onto the Antigane infra
VPS. (Docs left the VPS in ANT-124: `apps/docs` is the Mintlify source,
board user deploys manually to `docs.peridot.id`.) Conforms to the infra platform contract (`infra/docs/application.md`): joins
the external `proxy` network, exposes internal ports only, owns its Traefik
labels. No infra repo changes are ever required.

## Prerequisites

1. VPS bootstrapped with the infra repo (Traefik on 80/443 + `proxy` network):
   `ssh root@VPS && cd /opt/infra && sudo bash bootstrap/bootstrap.sh`
2. DNS A-records (main VPS `76.13.16.183`, test VPS `107.173.130.7`):
   - `peridot.id` → `76.13.16.183` (wallet apex)
   - `api.peridot.id` → `76.13.16.183` (API)
   - `dashboard.peridot.id` → `76.13.16.183` (dashboard)
   - `testnet-api.peridot.id` → `107.173.130.7` (test API)
   (`docs.peridot.id` is Mintlify-hosted — no VPS records. Retired-host records
   are removed at cutover.)
3. Google OAuth console: register the redirect URIs on the OAuth 2.0 client
   (one client shared by prod + sandbox):
   - `https://api.peridot.id/v1/auth/google/callback`
   - `https://testnet-api.peridot.id/v1/auth/google/callback`
   (redirect lands back on the wallet via CLIENT_SUCCESS_URL).
4. Firewall: 80/tcp and 443/tcp open.

## First deploy (Infisical Cloud)

Secrets live in Infisical Cloud, project `peridot-id-uf-w9`
(`51f99bb1-16c8-4b74-be1f-52657e066a93`), envs `dev` / `test` / `main`:

- `/apps/api` — runtime secrets (`DATABASE_URL`, `JWT_*`, `GOOGLE_*`, `DOKU_*`, `PID_*`, …)
- `/apps/wallet` — `VITE_*` (public build args)

Docs are Mintlify-hosted since ANT-124 (`apps/docs` is the Mintlify source, board user
deploys manually) — no VPS docs service, no build args, no secrets, no env.

There is no `/deploy` folder — it only duplicated the above. Delete it in the
Infisical UI for every env if it still exists. Deploy meta (`NAMESPACE`,
`NEW_API_HOST`, `LEGACY_API_HOST`) is hardcoded in `up.sh`, not stored as secrets.

### MCP OAuth config

Documented in `apps/docs/insight.mdx`; set in Infisical `/apps/api` (dev/test/main)
or the matching `deploy/.env.{main,test}.example`:

- `MCP_OAUTH_CLIENTS` — JSON array of predefined public clients
  (`{ clientId, name, redirectUris }`); empty = built-in ChatGPT/Claude clients,
  `[]` disables all clients (live kill switch for existing access/refresh tokens).
- `MCP_RESOURCE_URL` — public `/mcp` URL access tokens are addressed to; empty =
  `<API_URL>/mcp` (`https://api.peridot.id/mcp` on main).
- MCP access/refresh/consent/code TTLs are code constants in
  `apps/api/src/shared/app-config.ts`, not env vars.
- The MCP surface is mainnet-only: the testnet stack answers `404` for `/mcp`,
  `/oauth/*`, `/.well-known/oauth-*` and `/v1/agent/*`.
- Agent payments have no feature-toggle env flag. `PID_PAYMENT_PROVIDER` defaults
  to `mock`; simulated mock execution requires an explicit
  `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true` (default off; never enable on prod).

```sh
ssh root@VPS
mkdir -p /opt/apps && cd /opt/apps
git clone https://github.com/peridotvault/peridot-id.git peridot-id && cd peridot-id

# One-time: persist the machine-identity creds for this host (0600 root).
# The identity is project-scoped (read) on /apps/{api,wallet}; up.sh
# exchanges these for a short-lived token on every run.
mkdir -p /etc/peridot-id
umask 077
cat > /etc/peridot-id/infisical.env <<'EOF'
INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=<universal-auth-client-id>
INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=<client-secret>
EOF
chmod 600 /etc/peridot-id/infisical.env

# Small VPS: ensure swap before the first build or it may OOM.
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile

./deploy/db-init.sh main        # creates peridot_id db/role + runs migrations
./deploy/up.sh main             # pulls secrets via `infisical run`, builds api + app (+ dashboard)
```

No `deploy/.env.*` exists on the VPS — secrets are fetched from Infisical at
deploy time. `INFISICAL_ENABLED=0 ./deploy/up.sh main` still reads a local
`deploy/.env.main` for offline/local use only.

> Plan note: the org currently allows a **single** machine identity, so both the
> prod and sandbox hosts share one project-scoped identity (each can read every
> env). Split into per-env identities once the Infisical plan allows for tighter
> isolation.

Traefik auto-detects the two services, issues HTTPS via Let's Encrypt, and
routing goes live. No infra change.

## Sandbox (test) stack — DOKU sandbox, no real money

A second, fully separate stack for testing apps (public + internal). Same code,
**separate** DB (`peridot_id_test`), DOKU **sandbox** credentials, JWT secrets,
cookie domain, and app registrations. Deployed from the `test` branch.

```sh
ssh root@VPS
cd /opt/apps/peridot-id
git clone https://github.com/peridotvault/peridot-id.git peridot-id-test
cd peridot-id-test
# Persist the same project-scoped identity as prod (see the plan note above):
mkdir -p /etc/peridot-id && umask 077
cat > /etc/peridot-id/infisical.env <<'EOF'
INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=<universal-auth-client-id>
INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=<client-secret>
EOF
chmod 600 /etc/peridot-id/infisical.env
./deploy/db-init.sh test   # creates peridot_id_test + migrations
./deploy/up.sh test
```

Domains: `testnet-api.peridot.id` on the test VPS — API + DB only, no web
services (the wallet and dashboard are one origin pair on the main stack).
Single Mintlify docs `docs.peridot.id`.

**Google OAuth:** the test stack reuses the production Google client, so add
`https://testnet-api.peridot.id/v1/auth/google/callback` to that
client's authorized redirect URIs. Never add localhost URIs to the prod client.

## Domain cutover checklist (ANT-405 — operator steps in Infisical, not code)

Traffic is peridot.id-only on this branch; going live is config + DNS:

- [ ] DNS A-records live for all 4 VPS hosts (human, registrar Hostinger — table below)
- [ ] TLS: Traefik `letsencrypt` resolver issues per-host certs on first request
      (~2 min) — verify with the commands below
- [ ] Infisical `/apps/api` (main + test): `CORS_ORIGINS` holds the canonical
      `https://peridot.id,https://dashboard.peridot.id,https://docs.peridot.id`;
      no retired origins
- [ ] Infisical `/apps/api` (main + test): `COOKIE_DOMAIN=.peridot.id` — the one
      mainnet session must be sent to the testnet API too (CI pins it).
- [ ] `GOOGLE_CALLBACK_URL` = canonical API callback per env (register both URIs first)
- [ ] `WALLET_URL` / `CLIENT_SUCCESS_URL` = canonical wallet per env (Thomas, ANT-117)
- [ ] Still HUMAN-GATED (not flipped by this change): `EMAIL_FROM=no-reply@peridotvault.com`
      (Brevo verified sender — a new sender domain needs human verification first),
      `DOKU_WEBHOOK_URL` (re-register with DOKU only when the API canonical host moves —
      Troy, ANT-120), `WEBAUTHN_RP_ID` (passkeys are bound to the RP ID — changing it
      orphans existing credentials; needs its own migration plan, never a silent flip).

**Google OAuth:** the test stack reuses the production Google client — both callback
URIs above are registered on it. Never add localhost URIs to the prod client.
**WebAuthn** RP ID derives from the wallet host — `peridot.id` on both stacks
(one wallet host, identity lives only in the mainnet DB). Existing credentials
bound to a retired RP ID need their own migration plan (Tyler + Security
review) — never flip silently.

### Sandbox SLA + faucet (ANT-287 sandbox MVP, DevOps ANT-290)

**No prod SLA for the sandbox in MVP — it is a best-effort test bed.**
Same VPS as prod (noisy-neighbor risk), no uptime target, deploys and
maintenance may interrupt it without notice. Never point production traffic
or real money at it; DOKU runs in sandbox mode there so real money can never
move anyway.

**Faucet (instant test money).** The API registers
`POST /v1/fiat/test-credit` ONLY when `PID_FAUCET_ENABLED` is exactly
`"true"` (fail-closed: unset/anything-else ⇒ route absent ⇒ 404, zero
ledger writes):

- Sandbox: `PID_FAUCET_ENABLED=true` (`deploy/.env.test.example` + Infisical
  test env `/apps/api`). Mints land on the internal fiat ledger via
  `fiat_issue` with `source='faucet'` (backend contract, ANT-289).
- Production: `PID_FAUCET_ENABLED=false`, set explicitly in
  `deploy/.env.main.example` + Infisical main env. Verify after every deploy
  touching fiat: `POST /v1/fiat/test-credit` on prod ⇒ 404.
- **Prod lock (board order 2026-10-21):** `deploy/up.sh main` refuses to
  deploy when the rendered config shows any value but `false`
  (`deploy/faucet-preflight.sh`; CI-enforced repo contract). Even a mistaken
  `true` in the main env aborts the deploy before any container builds.
- Caps (proposed, CTO confirms via ANT-287 OQ-1): per-call max Rp50.000,
  Rp100.000 + 10 calls/identity/day, backend-hardcoded.
- Abuse alert: installed automatically by `up.sh` (`deploy/alerts/install.sh`;
  sandbox `*/15`, production `*/5` with `ALERT_ENV=production` for the prod-zero
  invariant). See `deploy/alerts/README.md`.

**Network switch.** One dashboard build serves both networks: the admin sidebar
Mainnet/Testnet switch stores `pid_network_mode` and reloads into that API
(`VITE_API_URL` plus the derived `testnet-api` sibling, overridable with
`VITE_TEST_API_URL`). No per-stack dashboard build args are needed, and the
wallet is one host too — see `docs/NETWORK_MODES.md`.

**Wallet URLs.** The wallet mirrors the screen into the address bar
(`/settings`, `/chains`, `/activity`, …). Its nginx server block must answer
unknown paths with the SPA shell, or a refresh on a deep link 404s:

```nginx
location / { try_files $uri $uri/ /index.html; }
```

## Update

```sh
# on the VPS (or via the GitHub Actions deploy workflow)
git pull && ./deploy/up.sh main      # production (branch main)
git pull && ./deploy/up.sh test      # sandbox (branch test)
```

## Rollback (ANT-385: tag-switch, no rebuild)

Every build is tagged `:<short-sha>` (default `TAG`) and aliased to `:latest`;
each deploy appends `<timestamp> env=<env> sha=<sha> tag=<tag>` to
`deploy/.deploys.log` (gitignored, lives on the VPS). Roll back by
re-running `up.sh` against a recorded tag — containers restart on the
existing images, nothing rebuilds:

```sh
tail -5 deploy/.deploys.log                      # pick the last-good tag
TAG=<prev-sha> SKIP_BUILD=1 ./deploy/up.sh main  # tag-switch rollback
curl -sk https://api.peridot.id/v1/health        # {"status":"ok","db":"up","sha":"<prev-sha>"}
```

`GIT_SHA` is baked into the API image and reported by `/v1/health`, so the
running version is always observable. Crons (`install.sh`) are idempotent —
re-running install on rollback is safe.

## Operate

```sh
./deploy/down.sh main
docker ps --filter name=peridot-id-api
docker logs -f peridot-id-api-1
```

## URLs

| Service   | Canonical URL (ANT-400 hard cutover) |
|-----------|--------------------------------------|
| Wallet    | https://peridot.id |
| API       | https://api.peridot.id |
| API docs  | https://api.peridot.id/docs |
| Docs      | Mintlify-hosted `docs.peridot.id` (board decision 2026-10-19; user deploys manually — NOT on this VPS) |
| Dashboard | https://dashboard.peridot.id |

Test stack on its own VPS (`107.173.130.7`): `testnet-api.peridot.id` only
(API + DB, no web services).
Single Mintlify docs host `docs.peridot.id`.

## peridot.id hard cutover (ANT-400 / ANT-405, DevOps-owned)

Each Traefik router matches exactly one canonical host (same Traefik, same
`letsencrypt` certresolver). Retired hosts are removed from every rule —
requests to them no longer route once DNS is withdrawn. Rollback is a plain
`git revert` + `./deploy/up.sh <env>` (previous deploy log line has the tag:
`TAG=<prev-sha> SKIP_BUILD=1 ./deploy/up.sh <env>`).

### DNS checklist (registrar: Hostinger — human action, then verify)

One-label rule (ANT-143): every host is exactly one DNS label under
`peridot.id` — Cloudflare Universal SSL (`*.peridot.id`) never covers nested
names like `sandbox.api.peridot.id` (edge 443 handshake failure, verified
2026-10-20), so nested names are never used. Keep this rule for all future hosts.

6 A-records (board marked DONE 2026-10-19; `docs.*` intentionally have NO
records — Mintlify hosts docs, user deploys manually, see table above).
Apex = `A`, no CNAME at apex:

| # | Host | Type | Value | Purpose |
|---|------|------|-------|---------|
| 1 | `peridot.id` | A | `76.13.16.183` (prod VPS) | wallet apex |
| 2 | `api.peridot.id` | A | `76.13.16.183` | API (router: ANT-116) |
| 3 | `dashboard.peridot.id` | A | `76.13.16.183` | dashboard (new service) |
| 4 | `testnet-api.peridot.id` | A | `107.173.130.7` (test VPS) | test API |

`www.peridot.id` already resolves to parking — leave it until brand decides
(redirect vs site); out of scope here.

Verify after DNS propagates (Traefik issues certs automatically on first
request via the existing `letsencrypt` resolver — allow ~2 min):

```sh
for h in peridot.id api.peridot.id dashboard.peridot.id \
         testnet-api.peridot.id; do
  echo "== $h"; dig +short $h A
  curl -sk -o /dev/null -w "%{http_code}\n" --max-time 10 https://$h/
done
curl -sk https://api.peridot.id/v1/health        # {"status":"ok"}
curl -sk https://testnet-api.peridot.id/v1/health # {"status":"ok"} (test VPS)
```

Retired-host expectation (after DNS withdrawal — connection refused / NXDOMAIN):
see `docs/RETIRED_HOSTS.md` for the verify loop (kept out of `deploy/` so the
CI retired-host guard stays green — infra surfaces must stay host-free).

### What this stack change does (and does not do)

- `deploy/compose.yaml`: each router matches its canonical host only
  (`api.peridot.id` / `testnet-api.peridot.id`, `peridot.id`,
  `dashboard.peridot.id`). The retired-docs redirect router is REMOVED
  (its match host is decommissioned; Mintlify serves `docs.peridot.id`).
- `deploy/.env.{main,test}.example`: all service URLs are canonical peridot.id;
  no retired examples remain.
- `deploy/up.sh`: per-env deploy-meta defaults only (`NEW_API_HOST`,
  `NEW_WALLET_HOST`, `NEW_DASHBOARD_HOST`, `DASHBOARD_API_URL`,
  `DASHBOARD_POPUP_URL`).
  Pre-set env or Infisical values win. `NEW_DOCS_HOST` is gone with the redirect.
- `Dockerfile.app` / `Dockerfile.dashboard`: build-arg defaults + CSP
  `connect-src` are canonical-host only.
- `.github/workflows/ci.yml`: retired-host guard fails the build on any
  reintroduction in infra surfaces (scoped — app/docs turf excluded).
- NOT in this change (sibling turf, tracked separately): Infisical value flips
  (`CORS_ORIGINS`/`COOKIE_DOMAIN`/`GOOGLE_CALLBACK_URL`/`WALLET_URL` — operator
  steps above); app-source host strings (Tyler/Thomas tickets); SDK preset
  defaults (already canonical with a runtime retired-host warning — Thomas);
  Mintlify docs deploy (board user, manual); Google OAuth redirect-URI
  registration (human); sender-domain migration (human-gated, see checklist).
- Monitoring: per-`Host` request/error/latency split must exist in dashboards
  from day 0 of the new rules; alert on TLS issuance failure for any of the 6
  VPS-hosted names (spec NFRs).

## Database

Uses the shared infra Postgres server (`infra` `services` profile) — one server,
many app databases. `db-init.sh` calls `/opt/infra/scripts/createdb.sh` to create
the `peridot_id` role + database, then runs `prisma migrate deploy`.

## SVM program deploy + treasury init (atomic, ANT-869)

The revenue vault (`InitTreasury`, disc 15) is gated on the program's
**upgrade authority** (WP4): the initer must be the current upgrade authority
recorded in the program's ProgramData (the program checks the program account
and ProgramData PDA; immutable/finalized programs are rejected). After that
gate it is **first-writer-wins**: whoever lands `init_treasury` first becomes
`admins[0]` and owns the fee stream via `WithdrawRevenue`. The contract
(ANT-801 H3) additionally binds `initial_admin == initer signer` — genesis
appoints self only, anything else fails `Unauthorized` (0x2). The deploy flow
below runs init **back-to-back in the same operator execution** (the deploy
makes the operator the upgrade authority), then verifies on-chain before
declaring success.

### Keys

| Key | Role | Storage |
|---|---|---|
| Operator keypair | Upgrade authority (fresh deploys) + initer + `admins[0]` (same key, one execution) | Operator machine only, 0600. Never in repo, logs, or chat — reference the path, never the bytes |
| Program keypair | Program id (`solana-keygen pubkey`) | Generated once per program; keep — redeploys/upgrades need it |
| Buffer keypair | Ephemeral upgrade buffer | Generated + deleted inside the script; never stored |

`PID_PROGRAM_ID` baked at build time (`cargo build-sbf`) MUST equal the
program keypair pubkey (ANT-215 guard, enforced by the script's Step 0 and by
the on-chain `check_id` gate). Mismatch = rebuild or wrong keypair, never
override.

### Order (never reorder, never skip)

```sh
export PATH="$HOME/.local/share/solana/install/releases/2.3.13/solana-release/bin:$PATH"
PID_PROGRAM_ID=<program-id> cargo build-sbf        # in contracts/svm/smart-account; output in contracts/svm/target/deploy
# fresh:
./deploy/svm-deploy-init-atomic.sh \
  --program-keypair <program-keypair.json> \
  --operator-keypair <operator-keypair.json> \
  --rpc-url <cluster-rpc> \
  --so-path contracts/svm/target/deploy/peridot_smart_account.so
# existing program:
./deploy/svm-deploy-init-atomic.sh --upgrade --program-id <program-id> ... # same flags
```

### Verification gate — before ANY funding

```sh
node deploy/svm-verify-treasury.mjs <program-id> \
  --expected-admin <operator-pubkey> \
  --rpc-url <cluster-rpc>          # read-only: no keypair, sends nothing
# exit 0 = PASS (config v1, admin_count>=1, admins[0]==operator,
#          config+treasury PDAs program-owned). Anything else = Do NOT fund.
```

No SOL, no tokens, no relayer funding moves to the treasury until this prints
`OK treasury verified`. The verify script is safe to run against any cluster
at any time.

### Genesis admin decision (recorded, ANT-869 §3)

**No hardcoded genesis admin in program code.** Rationale: the program id
itself is already the trust anchor (baked `PID_PROGRAM_ID` + on-chain
`check_id` gate); a hardcoded admin pubkey would add a rebuild-and-redeploy
rotation path for zero frontrunning benefit, because H3 (`initial_admin ==
initer`) + atomic deploy+init already makes the operator the only possible
genesis admin. The admin set stays mutable on-chain (`AddAdmin`/`RemoveAdmin`)
for rotation without redeploys.

### Rollback

Treasury init is **irreversible** on that program id (upgrade-authority gate +
first-writer-wins have no undo). If init is not yours (script exits 3/4, or
verify FAILs): do NOT retry
init — redeploy under a **fresh** program keypair (new program id) and re-run
the atomic flow. Never reuse a raced program id in production.

### Mainnet gate

NEVER run any of the above against mainnet without a board order recorded in
the ticket. Local validator and devnet dry-runs are the default proof (paste
tx sigs + `solana account` dumps in the task comment).

### Observability

Failures are unambiguous and name the recovery: the atomic script prints
`ALERT ...` lines, the verify script prints `FAIL treasury verify: ...`
(3am rule: any non-zero exit means "do NOT declare success / do NOT proceed
to funding").
No secret bytes ever enter logs — only pubkeys and signatures.

## Notes

- Images build from source on the VPS (serially via `./deploy/up.sh`: api, app, dashboard); the
  app's `VITE_API_URL` is baked in at build via a Docker build arg. Changing it
  requires a rebuild.
- Solana is `devnet` for now (relayer funded on devnet). The Solana chain, its
  RPC endpoints, and the smart-account program id live in the DB chain registry
  (edited in the workspace admin), not in env. Mainnet later = register the
  mainnet chain + contracts there and fund the relayer on it.
- The GitHub Actions `deploy.yml` mirrors live2dev: on push to `main` it runs
  typecheck, then SSHes to the VPS and runs `./deploy/up.sh main`.