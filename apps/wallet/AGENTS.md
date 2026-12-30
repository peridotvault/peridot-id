# AGENTS.md — wallet (`apps/wallet`) foldering

First-party wallet app (Vite + React web SPA). Hand-rolled navigation in
`src/App.tsx` (shell) driven by the route registry (`src/pages/route.tsx`);
screens communicate via callback props (`onDone`, `goSend`, …), never imports.

## Reuse before you build (shared first)

Look in `src/shared/` before writing any UI or helper: `components/ui/`
(design-system primitives), `components/shell/`, `data/`, `hooks/`, `app/`.
If it exists — or the code is 90% of it — use or extend it. Copy-pasting shared
markup, re-declaring an existing class list, or hand-rolling a second variant
of an existing primitive is a bug, not a style choice. Only when nothing
covers it: add it to `shared/components/ui/` once, then use it from every call
site (same commit — no second copy).

- Dialogs: `BottomSheet` (`shared/components/ui/BottomSheet.tsx`) is the one
  dialog surface — bottom drawer, or `center` for a centered panel. It owns the
  scrim, title bar, close button, scroll area and optional `footer` action bar;
  call sites pass only content. Never write your own scrim, panel or close.
- Panels `Card`/`CARD_CLASS`, rows `ListRow`/`RowTile`, sections
  `Section`/`SectionHead`/`SectionTitle`, controls `Pressable`, `UIButton`,
  `IconButton`, `TextField`, `NumberField`.
- Load the skill **before** writing code, not after: Arctis `frontend`
  (`.agents/skills/frontend/SKILL.md` + `references/`) for ownership and
  screen/overlay boundaries, then `frontend-design-guidelines`,
  `design-taste`, `number-formatting`, `page-load-animations`, and `ui-sdk`
  when the change touches them. Running `validate-architecture.mjs` at the end
  is a check, not a substitute for reading the skill first.

## Layout

### App frame (one owner)

`AppColumn` + `shared/styles/theme.ts` own the frame; screens never draw it.

- One static layout at every viewport (phone, tablet, desktop): the centered
  max-w-576 column (`styles.rail`) plus the sticky bottom `TabBar`. No left/right
  rails, no sidebar, no width-based layout switch.
- The viewport minimum lives on the AppColumn wrapper (`min-h-viewport` in
  `base.css`: `100vh` with the `100dvh` upgrade) so the testnet banner above
  the shell is counted once instead of added on top. Never put `minHeight`
  inline: an inline style cannot carry the `vh` fallback, so a browser without
  `dvh` drops the declaration and the rails stop where the content ends.
- `styles.rail` is the only element with `borderLeftWidth`/`borderRightWidth`.
  It grows to fill a short page and never shrinks inside the fixed push
  overlay. A page or feature that adds its own height or side border forks the
  frame. Guarded in CI (see Guards).
- Every pushed screen's first block is `Section className="border-t-0"` →
  `SectionHead className="pt-0 …"` → `PushHeader` (title, back, ≤3 icon
  actions). Settings was the last holdout; the text `BackButton` variant is
  gone so the frame cannot drift.
- One top gap, owned by the chrome: the first block adds **no** top padding of
  its own. Tab roots keep `SectionHead`'s default `pt-5` (20px below Home's
  `TopBar`, the only brand bar);
  pushed screens pass `pt-0` because `PushHeader` pads itself. Never `pt-10` or
  any larger override — that is how Home/Money/Insight/Profile drifted 20px
  apart from Activity. Guarded in CI (see Guards).

```
src/
  App.tsx             # shell/composer — wires pages registry + providers + TabBar
  pages/
    route.tsx         # root registry: one entry per screen (imports ./<domain>/<Page>)
    <domain>/         # auth|home|chain|fiat|explore|identity|embed|agent — page files
                      # plus that group's route.tsx (registry for the group).
                      # Flat: no deeper subfolders. Route-private helpers live
                      # in-file. Never screen→screen imports.
  shared/             # highest reusable layer: usable by >1 feature AND by shell
    styles/           # index.css (+tokens/base split), theme.ts
                      # (TS token source, byte-identical to tokens.css;
                      # brand.md is the spec),
                      # stylesheet.ts (StyleSheet + flatten, Phase 4 exceptions)
    data/             # apiCache.ts (cachedRead/invalidate/clearApiCache),
                      # market.ts (quote/history shaping, range labels),
                      # marketApi.ts (/v1/market reads + freshness status),
                      # portfolio.ts (device-observed snapshots), historyStore.ts
                      # (SDK HistoryStore over Dexie), currency.ts (IDR/USD pref
                      # + rates from the market quotes), fiat.ts
                      # (FiatItem/FiatLedgerItem + labels + sumIdr),
                      # format.ts (fmtDate feed helper, used by 2 feats),
                      # numberInput.ts (grouped amount format/parse),
                      # networkMode.ts (testnet store; view: hooks/useNetworkMode)
    app/              # AppContext.tsx (SDK provider + usePeridot()),
                      # config.ts (mainnet/testnet API bases + boot mode),
                      # fiatEnsure.ts (post-auth
                      # provisioning check), shims.ts (Buffer bootstrap,
                      # first import in main.tsx), openExternal.ts
                      # (openExternalUrl, guards via safeUrl.ts), safeUrl.ts
    components/
      ui/             # generic primitives: Pressable, UIButton, TextField,
                      # NumberField (grouped amount input),
                      # Sparkline (price/value chart, Home + coin detail),
                      # BottomSheet (the one dialog surface), ScrollArea,
                      # BackButton,
                      # PushHeader, AsciiRidges(*), Section/SectionHead,
                      # CellGrid, BrandMark
      shell/          # app chrome: TabBar (bottom dock, all viewports), TopBar
                      # (rendered by each tab root, not the shell),
                      # BrandTop, ProfileButton,
                      # AppColumn, LoadingScreen, AccountSwitcherModal
      icons.ts        # lucide barrel (deep per-icon imports only)
    hooks/            # session bootstrap/sync, startup gate, networkMode
                      # view, wide layout, window dimensions
  feat/<domain>/      # auth | chain | fiat | identity | embed | explore | agent — one domain
                      # capability each (one SDK namespace); each: components/
                      # hooks/ utils/ — no loose files
  modules.d.ts        # ambient type shims (stays at src/ root)
```

## Import rules

1. `pages/<domain>/` → may import from `shared/`, `feat/`, and its own group's
   page files (through `route.tsx`). **Never** from another screen or another
   group. `pages/route.tsx` may import every group's `route.tsx`. No subfolders
   below a group — route-private helpers live in the screen file.
2. `shared/` → may import from `shared/` only (any subfolder).
   **Never** from `pages/` or `feat/`. Shell-only app-wide modules
   (`app/config`, `app/fiatEnsure`, `components/shell/TabBar`) live
   here, never in a feat. `components/ui/` primitives never import
   from `components/shell/` (shell composes ui, not the reverse).
3. `feat/<domain>/` → may import from `shared/` and from its **own**
   folder only. **Never** from `pages/`, **never** from another feat.
   Needed by 2+ feats? Promote it to `shared/`.
4. `src/App.tsx` may import from `pages/route`, `shared/`, and `feat/`.
   Nothing may import from `App.tsx`.
5. New code: route-private (1 screen, incl. multi-namespace assembly and
   pure nav/chrome) → in-file helpers in the screen (`pages/` is flat);
   single-domain → `feat/<domain>/` (private: never import another feat,
   `shared/` never imports `feat/`); used by 2+ domains → `shared/`.
   `shared/data|hooks|app` must be multi-domain or shell infra (the
   composition root: App + shell chrome). `shared/components/ui` is the
   design system — generic primitives, exempt from multi-use.
   Test: which SDK namespace does it wrap? More than one (or none) means
   it is not a feat. No new top-level `src/*.ts` files.
   File names: camelCase `.ts` (components PascalCase, hooks `useX`);
   single-word lowercase allowed (`fiat.ts`, `sso.ts`); never kebab-case.

## Page → domain map (no `Page` suffix — the folder says it)

- `auth`: Login, Provisioning, Approve
- `home`: Home (dashboard aggregate; all route-private code in-file) and
  Insight (tab root; reads Home's published snapshot)
- `chain`: Send, Receive, Swap, Activation
- `fiat`: Money (tab root: IDR balance, actions, ledger feed), Topup,
  FiatTransfer, FiatDetail, FiatLedgerDetail
- `identity`: Profile, EditProfile, ConnectedAccounts, Passkey,
  Sessions, AppConnections, AiAssistants (MCP connections), Settings
- `explore`: Explore (tab root: markets/stocks/ETFs + RWA), Category (Stocks/ETFs)
- `agent`: AgentPayments (payment requests inbox), AgentPaymentReview
- `about`: About (standalone route outside the shell)
- `embed`: EmbedConnect (iframe entry, shell-routed — not in tab nav)

## Guards (CI, `rg`-style like the other repo guards)

```sh
W=apps/wallet
# shared must not reference pages/ or feat/, and must never escape src/shared/
rg "from\s+['\"][^'\"]*(pages|feat)/" $W/src/shared && exit 1
rg "from\s+['\"]\.\./\.\./\.\./" $W/src/shared && exit 1
# pages: groups are flat; a page imports shared/, feat/ or a sibling page in
# the same group (route.tsx), nothing wider. Structural truth lives in
# .agents/skills/frontend/scripts/validate-architecture.mjs (CI runs it too).
test -z "$(find $W/src/pages -mindepth 2 -type d)" || exit 1
rg -o "from\s+['\"]\.[^'\"]+['\"]" $W/src/pages | rg -v "shared/|feat/" \
  | rg -v "from\s+['\"]\./[^'\"]+['\"]" && exit 1
# ui primitives never import shell chrome (shell composes ui, not the reverse)
rg "from\s+['\"][^'\"]*components/shell/" $W/src/shared/components/ui && exit 1
# no cross-feat imports: every RELATIVE import in feat/ must stay in-folder
# (./ same-dir or ../components|hooks|utils) or go to shared/. Catches the
# ../../<other-feat>/ shape the old feat/ substring check was blind to.
for f in auth chain fiat identity embed explore agent; do
  rg -o "from\s+['\"]\.[^'\"]+['\"]" $W/src/feat/$f \
    | rg -v "shared/" | rg -v "from\s+['\"]\./[^'\"/]+['\"]" \
    | rg -v "from\s+['\"]\.\./(components|hooks|utils|types)/" && exit 1
done
# one owner of the app frame: viewport minimum + rail lines live in
# AppColumn/theme.ts. About is the standalone route outside the shell.
rg -n "min-h-dvh|min-h-screen|100dvh|100vh|border-l\b|border-r\b" \
  $W/src/pages $W/src/feat $W/src/shared/components/ui \
  --glob '!apps/wallet/src/pages/about/**' && exit 1
# one top gap: the chrome owns it. Tab roots keep SectionHead's pt-5, pushed
# screens pass pt-0 after PushHeader. Any larger first-block offset is drift.
rg -n 'SectionHead className="[^"]*\bpt-([6-9]|[1-9][0-9])' $W/src/pages && exit 1
# market provider ids/hosts/keys live on the API: clients read /v1/market/*
# and the logo proxy only (CI runs the same guard across the client packages).
rg -n "api\.coingecko\.com|pro-api\.coingecko\.com|blockscout\.com|coin-images\.coingecko\.com" $W/src && exit 1
```

## Execute gate (unknown-target disclosure)

- Every `peridot.wallet.execute` call site must route through
  `assertExecuteGateAllows(action, payload, { unknownAcknowledged })`
  (`feat/auth/utils/knownPrograms.ts`) BEFORE any passkey ceremony.
  New direct `execute` calls without the gate are a spec violation.

## Surfaces (one contract, no drift)

`brand.md` § "Surfaces and shape" owns the table; this is the enforceable part.

- Page `bg-background` (#151515) · panel `bg-card` (#1e1e1e) +
  `border-border` + `rounded-lg` · overlay `bg-popover` + `border-border` +
  `rounded-xl` · control `bg-elevated` (#252525) + `border-border` +
  `rounded-md`. That ramp is the peridotbase landing one — do not invent a
  fifth step.
- New panels use `shared/components/ui/Card.tsx` (`<Card>` or `CARD_CLASS` when
  the class list is composed as a string). Never hand-roll a panel.
- Buttons: `outline` transparent + `border-border` + `hover:bg-hover`,
  `primary` ink `bg-primary`/`text-primary-foreground` (hover `/80`), `danger`
  `bg-danger/10`. Only the primary action is filled; green is a state accent
  (ring, active marker, success, data lines), never a button fill.
- Rails separate sections only: `Section` (`shared/components/ui/Section.tsx`)
  owns `border-t border-line`. Inside a section there are no row lines —
  `ListRow` has no hairline prop, `DetailRow`/cards add no `border-t`/
  `divide-y`. The one exception is the coin detail tree rail (a 1px branch
  per leg in column 1, no rounded corner) because those rows are children of
  one token.
  Guard: `rg -n "divide-y|hairline" apps/wallet/src` must print
  nothing.
- `bg-surface` is retired (duplicate of `bg-card`). One hover fill only:
  `hover:bg-hover` (`--color-hover` #ffffff12). `bg-muted` is never a fill;
  selected states are `bg-elevated`.
- Guard: `rg -n "bg-surface|hover:bg-muted" apps/wallet/src` must print
  nothing, and no bordered container may be filled with `bg-background`.

## Number inputs (one rule)

Every field that takes an amount is `shared/components/ui/NumberField.tsx` —
never a raw `TextField` with `keyboardType="numeric"`. It groups thousands while
the user types (`1,234,567.89`; comma groups, dot is the decimal) and hands back
the same grouped string; read the number with `parseAmountInput()` from
`shared/data/numberInput.ts`. IDR/whole-unit fields pass `decimals={0}`. Text
fields (address, note, email, OTP) stay `TextField`.

- Topup keeps its own `digitsOnly`/`groupDigits` (id-ID dot grouping, integer
  Checkout amounts) — migrating it to `NumberField` is the one open exception.
- Guard-worthy: a new numeric input that bypasses `NumberField` is a spec
  violation; the formatter has tests in `test/numberInput.test.mjs`.

## Done (Phase 1)

- `feat/chain/hooks/useActivationGate.ts` — single activation gate
  (was duplicated in Receive/Activation).
- `feat/chain/hooks/useCopyAddress.ts` — keyed clipboard (was duplicated).
- `shared/data/fiat.ts`: `fmtIdr`, `transferFeeOf`, `pickMethod`
  (were duplicated in Topup/Approve).
- `feat/fiat/components/FiatQuoteBreakdown.tsx` — single quote breakdown +
  method picker used by TopupScreen and ApproveScreen (screens may import
  any feat, so it lives in feat/fiat, not shared/).

## Done (Phase 2 — screens are slim composers)

- Home → `pages/home/Home.tsx` (route assembly: `useHomeData`, `calcTotal`,
  `TotalBalanceSection`, `QuickActions`, `SendChoiceModal` in-file — no
  single feat owns them) over `feat/chain/{utils/coins,components/AssetSection}`
  + `feat/fiat/components/FiatAccountActions` (now on the Money tab).
- Activity → `pages/activity/Activity.tsx` composes `feat/chain/hooks/useChainHistory`
  + `feat/fiat/hooks/useFiatHistory` (merge + tab header inline — composition
  is the page's job) over `feat/chain/components/ChainRow` and
  `feat/fiat/components/{FiatRow,LedgerRow}`.
- Receive/Activation → `feat/chain/{utils/depositTargets,
  hooks/useDepositTargets,components/DepositCardList,SolActivationModal,
  DepositAddressCard,ActivationStatusCard}` (reuses Phase-1 gate/copy hooks).
- Topup → `feat/fiat/{utils/topupAmount,hooks/useDepositQuote,
  hooks/useCheckoutSync}`.
- Approve → `feat/auth/{utils/popupAction,hooks/usePopupRequest,
  components/PopupReview}` + `feat/fiat/hooks/useFiatPrepare`.
- Login → `feat/auth/{hooks/useAppVerified,useLoginSession,usePidClaim,
  useSignInMethods,useConsentActions,utils/parseOAuthError,
  components/PidClaimForm,LoginOptions}` (+`finishSso` lives in `utils/sso.ts`).
- Deliberately duplicated (not unified): Home vs Activity `TabButton`
  variants, modal vs explainer activation copy.

## Done (Phase 4 — Tailwind styling)

- Tokens in `shared/styles/tokens.css` `@theme` (byte-identical to `styles/theme.ts`;
  `styles/theme.ts` stays the TS token source). Per-file `StyleSheet.create` is
  gone except documented exceptions.
- Rules: paint via `className`; `flexDirection` stays a style prop and
  `Pressable` (plain `<button>`) backgrounds/borders/padding go on an inner
  wrapper `div` (inline style beats any class). Never
  `bg-[rgba()]` (scanner skips it — use `bg-black/60`-style modifiers);
  icon color via `text-*`, never the `color` prop (dynamic tint values
  stay inline props); placeholders via `[--placeholder:var(--color-…)]`.
  Text sizes use scale tokens only (`text-xs`…`text-5xl`) — never `text-[]`.
- `shared/components/ui/BackButton.tsx` — single back affordance used by all
  detail screens. `UIButton` keeps its stylesheet (variant backgrounds
  live on the `Pressable` itself); `BottomSheet` keeps one scrim style
  for the same reason. `ScrollArea` inners keep plain objects (no class
  path) — so `theme.ts` keeps the shared `styles` block (`container`,
  `card`, `input`, …) while per-file blocks are gone.

## Done (Phase 5 — semantic DOM, no RN shim)

- `src/shared/primitives.tsx` is deleted. Elements are semantic HTML:
  `View`→`div` (+`flex flex-col`, shim default), `Text`→`span`/`p`/`h1`,
  `Pressable`/`TouchableOpacity`→`shared/components/ui/Pressable.tsx`
  (plain `<button>`), `TextInput`→`TextField.tsx`, `ScrollView`→`ScrollArea.tsx`
  (same props), `Image`→`img`, `Modal`→`components/ui/BottomSheet.tsx`,
  `Linking`→`shared/app/openExternal.ts`,
  `Alert`→`window.confirm`. Style helpers live on in `shared/styles/stylesheet.ts`.
- Exactly one `h1` per screen (screen title; `PushHeader` title is the `h1`
  on pushed screens). Guard: `rg "shared/primitives" apps/wallet/src apps/wallet/App.tsx` must print nothing.

## Done (Phase 14 — legacy inline styles removed)

- All wallet screens are class-only. `shared/styles/theme.ts` keeps `theme`
  (colors/fonts/layout) and a `styles` block that is LAYOUT ONLY (`shell`,
  `rail`, `stackBox`, `rootFill`, `overlayFull`) — consumed solely by `AppColumn`.
  The old text tokens (`title`, `subtitle`, `label`, `card`, `mono`, `input`,
  `error`, `hint`, `container`, `screen`) are gone.
- `TextField` owns its skin (`FIELD_CLASS`: `rounded-md border border-border
  bg-surface px-3 py-3 text-base`), so call sites never pass `style`. A field
  that must sit inside a custom container (login email row) opts out with
  `border-0 bg-transparent p-0`.
- Mapping used everywhere: hint `text-xs text-muted-foreground`, error
  `text-sm text-danger`, label `text-xs font-medium text-muted-foreground`,
  section title `<SectionTitle>` (`text-base font-semibold`, `h2`), screen
  title `text-xl font-semibold`, figures `font-sans text-sm`. No arbitrary
  `text-[13px]`; radius stays md/lg/xl per control.
- Never uppercase: no `uppercase` utility and no CAPS copy (acronyms keep
  their own case). Guard: `rg -n "uppercase" apps/wallet/src` must print
  nothing.
- Inline `style` survives only for things classes cannot express: Pressable
  `flexDirection` (its base inline style is `column`), dynamic tints
  (`color + "22"`), computed widths (level bar), QR colors, disabled opacity.

## Done (Phase 12 — shadcn primitives, ui-sdk behavior)

- `shared/styles/cn.ts` — `cn()` (clsx + tailwind-merge), shadcn's class merge.
- `shared/components/ui/Button.tsx` — shadcn Button: `buttonVariants` (cva)
  carries the brand skin (square, `px-5 py-[15px]`, outline/primary/danger).
  `UIButton` is the thin wrapper that keeps the old call-shape
  (`title`/`icon`/`note`/`align`).
- `shared/components/ui/Dialog.tsx` — shadcn Dialog on `@ui-sdk/react/dialog`
  (top layer, focus trap, Escape, focus returned); content is a transparent
  full-bleed layer. `BottomSheet` is the one surface built on it (scrim, title,
  close, scroll, `footer`), so callers never draw their own.
- Deliberately not ported: `ScrollArea` (native scroll + themed scrollbar in
  `base.css` is already all it needs). `NumberField` stays ours (grouped IDR
  format + `parseAmountInput` have tests; ui-sdk's Number Input does not
  guarantee the same grouping).
- Phase 15 moved the rest onto ui-sdk parts (see below).
- Before touching these, read `node_modules/@ui-sdk/react/docs/llms.txt` and the
  matching `docs/components/*.md`; `@ui-sdk/core/web.css` default look lands in
  `layer(components)`, below Tailwind utilities, so utilities win.
  Its default *skin* (32px button height, inline padding, border, hover fill,
  32px field height) is neutralised for our parts in `styles/base.css` →
  `@layer components`; without that reset a ui-sdk part overrides the caller's
  size (the sheet scrim collapsed to 32px, because a fixed height beats
  `inset: 0`).

## Done (Phase 13 — shadcn token contract)

- `shared/styles/tokens.css` + `theme.ts` grew the shadcn semantic aliases on
  the same palette: `primary/secondary/destructive/accent` + their
  `*-foreground`, `card-foreground`, `popover*`, `input`, `ring`, `--radius*`
  (all `0px`). `theme.ts` mirrors every scalar; chart/sidebar stay CSS-only.
- `Button` and `TextField` carry `data-slot` (`button`/`input`) +
  `data-variant`/`data-align` for the shared primitive contract. No class or
  markup change.

## Done (Phase 3 — App.tsx is a pure composer)

- `shared/hooks/useSessionBootstrap.ts` — bootstrap, post-auth routing,
  account-switch reload (+`Screen` union, shared by shell and hooks).
- `shared/hooks/useSessionSync.ts` — cross-tab/refocus sync (subscribes
  once, conditions via refs).
- `shared/hooks/useStartupGate.ts` — fonts, 8s failsafe, splash handoff.
- App.tsx keeps: client instantiation, screen state, router JSX, `logout`,
  selection callbacks. The `Screen` type lives with the session hook;
  `loginContext` is typed `unknown` there (only truthiness matters —
  keeps the shared→feat guard green).

## Done (Phase 6 — foldering resync)

- `feat/embed/` is a sixth domain (guard loop covers it now): Screen lives
  in `pages/embed/EmbedConnect.tsx`, bridge in `feat/embed/hooks/useEmbedBridge.ts`,
  client in `utils/embedClient.ts` — no loose files at feat roots.
- `feat/auth/popupLogin.ts` + `sso.ts` moved to `feat/auth/utils/`
  (were loose at the feat root); all importers updated.
- `shared/utils/` (empty, only `.gitkeep`) deleted. Rule 5 still holds:
  new shared code lands as a named top-level module, not a utils pile.

## Done (Phase 7 — grouped folders, deep modules)

- `src/index.css` → `shared/styles/` (`index` + `tokens` + `fonts` +
  `base` split); `theme.ts` + `styles.ts`→`stylesheet.ts` joined them.
  `main.tsx` re-pointed. Byte-identical token rule now spans
  `styles/tokens.css` ↔ `styles/theme.ts`.
- `shared/` grouped by role: `styles/` (paint), `data/` (reads:
  apiCache, currency, fiat, networkMode), `app/` (bootstrap:
  AppContext, config, fiatEnsure, shims, openExternal, safeUrl),
  `components/{ui,shell}` + `icons.ts`, `hooks/` (unchanged).
  `useNetworkMode` stays in `hooks/` (view over the `data/` store).
- `TopBar` + `HomeHeader` moved `feat/wallet/components/` →
  `components/shell/`. Ownership: each parent (tab root) page owns its top
  bar — Home renders `TopBar` (asset-source picker + brand), the other tab
  roots render their own title row — while every pushed page shares
  `ui/PushHeader` (back + title + ≤3 actions). The shell mounts neither, and
  only Home carries the brand bar. A new pushed page must use `PushHeader`.
- `screens/` → `pages/` in domain folders mirroring `feat/` (= map above);
  `*Screen` suffix stripped (`Home`, not `HomePage` — the folder says it).
  The `Screen` union type keeps its name (router vocabulary, not a file).
- `FiatSection` moved `feat/wallet/` → `feat/fiat/components/` (fiat rail was
  mis-homed); `SectionTitle` → `components/ui/` (2-domain generic).
  Verified the rest of the fiat smell in `feat/wallet/` is legitimate:
  dashboard aggregate (`useHomeData`), portfolio total (`assets`,
  `TotalBalanceSection`), send entry (`SendChoiceModal`).
  Guards rewritten for depth: screens allowlist (`shared/`|`feat/`
  only), shared no-escape (`../../`), ui-never-imports-shell.
- Depth check (codebase-design): moves only, no new interfaces —
  `data/` modules (`cachedRead`, `fmtIdr`, network store) were already
  deep; nothing introduced a hypothetical seam.

## Done (Phase 8 — feat = model)

- `feat/wallet/` split: on-chain model → `feat/chain/` (send, receive,
  deposit targets, activation gate, address utils, `history.ts` chain
  formatters + `useChainHistory`); dashboard aggregate → `feat/home/`
  (`useHomeData`, `assets`, `TotalBalanceSection`, `AssetSection`,
  `QuickActions`, `SendChoiceModal`). `pages/wallet/` split the same way
  (`pages/home/Home`, `pages/chain/Send|Receive|Swap|Activation`).
  Moves only — same depth, so `shared/`/`../utils/` imports unchanged.
- `feat/activity/` dissolved (a read-projection, not a model): `ChainRow`
  → `feat/chain/`; `FiatRow`/`LedgerRow` + fiat selectors →
  `feat/fiat/utils/history.ts`; `fmtDate` → `shared/data/format.ts`
  (rule 5: used by 2 feats); merge (`selectVisible`) + tab header inlined
  in `pages/activity/Activity.tsx`; `useActivityFeed` split into
  `useChainHistory` + `useFiatHistory` (each half verbatim, same resub).
  Supersedes the Phase 7 "fiat smell is legitimate" note above.
- Guard loop covers `auth chain home fiat identity embed` now.

## Done (Phase 9 — route-private code colocates, feat = one namespace)

- `feat/home/` was a route-named bucket (same sin as `feat/wallet/`),
  corrected same-session: its 6 files → `pages/home/{components,hooks,
  utils}/` (private to the Home route). `useHomeData` wraps 5 SDK
  namespaces — no single feat can own it; the portfolio sections and
  nav chrome wrap none. Assembly + chrome belong to the route.
- Rule 5 fixed (it manufactured fake feats): 1 screen →
  `pages/<route>/` submodules; single-domain, 2+ screens →
  `feat/<domain>/`; 2+ domains → `shared/`.
- Guards: pages allowlist now also bans `../../` in non-shared/feat
  relative imports (escaping the route folder); cross-feat loop covers
  `auth chain fiat identity embed`.

## Done (Phase 10 — pages are flat, feat owns its domain)

- `pages/home/` submodules deleted (the Phase 9 colocation violated the
  pages-are-pure-screens law): chain-pure `assets.ts` (`Coin`,
  `fmtBalance`, `shortMint`, `buildCoins`) → `feat/chain/utils/coins.ts`;
  `AssetSection` (already fully props-driven) → `feat/chain/components/`
  (zero import changes — same depth); `useHomeData`, `calcTotal`,
  `TotalBalanceSection`, `QuickActions`, `SendChoiceModal` inlined in
  `pages/home/Home.tsx` (~410 lines: honest size for a dashboard —
  assembly + chrome belong to the route).
- `calcTotal` unit test dropped (`tokens.test.mjs` keeps `buildCoins`/
  `shortMint` from `feat/chain`): testing it would mean importing from a
  page — a layering violation. Covered by typecheck.
- `shared/` audited file-by-file: everything live, no deletions.
  `HomeHeader` is used by `TopBar`, `useWideLayout` by `TabBar`/`AppColumn`,
  `useWindowDimensions` by `useWideLayout` — a premature delete was caught
  and restored before verification. Single-use generics (`Modal`,
  `BottomSheet`, `BackButton`) stay: `shared/components/ui` is the design
  system, exempt from multi-use (moving a generic Modal into a feat would
  be wrong-homing). `shared/data|hooks|app` = multi-domain or shell infra.
- Guards fixed: pages = flatness (`find -mindepth 2 -type d`) + strict allowlist
  (no submodules left to allow); cross-feat check rewritten — the old
  `feat/` substring match was blind to `../../<other-feat>/` imports
  (green in practice, broken in theory; verified both directions).

## Done (Phase 11 — naming standard, types verdict, OCP tables)

- File names standardized to camelCase (was mixed kebab/camel): 8 renames
  (`apiCache`, `networkMode`, `fiatEnsure`, `popupLogin`, `depositTargets`,
  `solanaAddress`, `topupAmount`, `embedClient`) + 2 content renames
  (`assets` → `coins`, chain `history` → `txFormat`; fiat keeps `history`
  — it holds history selectors). Kept deliberately: `knownPrograms.ts`
  (registry is the noun), `sso.ts`, `SolActivationModal` (Solana-specific),
  `vite-env.d.ts` (Vite standard), kebab `*.test.mjs` (test-dir convention).
- Types verdict: no wallet `types/` folder needed. All entities come from
  `@peridotvault/pid-types` (410-line single index, no local duplicates);
  view models already homed (`Coin`/`DepositTarget` in `feat/chain`,
  `FiatItem`/`Currency`/`Rates`/`NetworkMode` in `shared/`, flow state in
  owner modules, screen props in-file). Deleted 2 stale `.gitkeep`s.
- OOP as tables, not classes (hooks can't be classes — paradigm mismatch):
  `meta()`/label switches → `Record`s, kind if-chains → `Set`s,
  `calcTotal` SOL/USDC branch → `RATE_FIELD` table, feed ternary →
  in-file `FeedRow`. New variants extend tables, not branches.
  Rejected: `ApiCache` class (module singleton is idiomatic), splitting
  `useHomeData`, branded primitives (over-engineering).

## Done (Phase 15 — every interactive control is a ui-sdk part)

Rule: a screen never writes its own interactive markup. Either it uses a part
from `@ui-sdk/react` directly, or one of the primitives below (which wraps a
part and owns the skin). No `role="dialog"`, no hand-rolled Escape/arrow
handling, no `createPortal` popover in `pages/` or `feat/`.

| Our primitive | ui-sdk part | Skin |
| --- | --- | --- |
| `ui/Pressable.tsx` | `button` | none (reset look); RN-shaped props (`onPress`, `accessibility*`) |
| `ui/Button.tsx` (`UIButton`) | `button` | `buttonVariants` cva (outline/primary/danger, `min-h-13 px-5`) |
| `ui/IconButton.tsx` | `button` (via Pressable) | filled/ghost |
| `ui/TextField.tsx` | `input` | `FIELD_CLASS` (`rounded-md border bg-elevated px-3 py-3 text-base`) |
| `ui/Label.tsx` | `label` | `text-xs font-medium text-muted-foreground` |
| `ui/ToggleRow.tsx` | `switch` + `thumb` | calendar-free 20x40 switch, row is a `<label>` |
| `ui/Dialog.tsx` (`BottomSheet`) | `dialog` + `dialog-content` | drawer/centered panel: scrim, title, close, scroll, `footer` |
| `packages/ui` `Popover` | — (ours) | popover/menu chrome shared with the dashboard |
| `confirm()` (not ours) | `alert-dialog` via `OverlayHost` (App.tsx) | `@layer components` rules in `base.css` |

Destructive/irreversible actions ask with `confirm()` from
`@ui-sdk/react/alert-dialog`, never `window.confirm` (CI-guarded). It resolves
`true` on the agreeing answer; `false` covers Cancel, Escape and refused
dismissals. The dialog has no backdrop part, so the dim is a `100vmax` shadow
spread in the same CSS block, and its two closes get our outline / destructive
skin there too.

Stays ours on purpose: `NumberField` (grouped IDR format, `numberInput` tests),
`ScrollArea` (native scroll + themed scrollbar), `Sparkline`, `AsciiRidges`,
`BrandMark`, `Section`/`Card`/`ListRow` (pure layout). `react-embed` stays
style-free and dependency-free — never ui-sdk.

The reset that keeps ui-sdk's default skin off our parts lives in
`shared/styles/base.css` (`@layer components`); adding a new ui-sdk part whose
default size/border/background would leak means adding it there.

## Insight research maintenance

When Insight research, benchmarks, risk bands or classification methodology
change, update `docs/research/cross-asset-risk-classification-and-scoring.md` in
the same task, including dated primary sources, implementation status and limits.
Supporting research notes do not replace the canonical paper update. Keep the
internal 1–10 presets distinct from regulatory scales and validated ratings.
