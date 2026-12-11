# PRD v6 — ui-sdk as the interaction layer

**Version:** 6.0
**Status:** Implemented (wallet + dashboard primitives, confirms, dashboard
segmented control); the three deferrals and why are in §7
**Supersedes:** PRD_v5 §"UI" where they conflict (component ownership), nothing
about the wallet model
**Builds on:** `@ui-sdk/react` + `@ui-sdk/core` 0.1.0-beta.13, Tailwind + shadcn
skin (`brand.md`), `apps/*/AGENTS.md`

---

## 1. Objective

Make **ui-sdk the only implementation of interactive behavior** in the product,
while the visual layer stays exactly what it is today: Tailwind classes, the
shadcn token contract, the peridot skin.

Non-goal: replacing Tailwind, shadcn tokens, `cn()`, or the cva tables. The skin
is ours; the behavior is ui-sdk's.

Non-goal: any visual change. The migration is done only when the rendered
output is pixel-identical at the same viewport (see §8).

---

## 2. The rule (one sentence)

**A screen never writes its own interactive markup.** It uses an ui-sdk part, or
a primitive that wraps one and owns the skin.

Therefore, in `pages/` and `feat/` (wallet) and `pages/`+`feat/` (dashboard):

- no `role="dialog"` / `aria-modal`, no focus traps, no `createPortal` overlays,
  no hand-written Escape / arrow-key / roving-focus handling;
- no raw `<button>` with its own press/keyboard logic;
- no raw `<input>`/`<textarea>` with hand-wired `id` + `aria-describedby` — the
  field part does that.

The rule is enforceable because it is a file-location rule, not a taste rule:
those attributes and handlers only appear in `shared/components/ui` (wallet) and
`shared/ui` (dashboard).

---

## 3. Ownership table

### Wallet — `apps/wallet/src/shared/components/ui/`

| Primitive | ui-sdk part | Skin lives in |
| --- | --- | --- |
| `Pressable` | `button` | none (reset look), inline RN-shaped style |
| `Button` (`UIButton`) | `button` | `buttonVariants` cva: `outline` / `primary` / `danger`, `min-h-13 px-5` |
| `IconButton` | `button` (through `Pressable`) | `filled` (default) / `ghost`, `size` sm/md |
| `TextField` | `input` | `FIELD_CLASS`: `rounded-md border border-border bg-elevated px-3 py-3 text-base` |
| `Label` | `label` | `text-xs font-medium text-muted-foreground` |
| `ToggleRow` | `switch` + `switch-thumb` | 20×40 switch inside a `<label>` row |
| `Dialog` → `Modal`, `BottomSheet` | `dialog`, `dialog-content` | transparent full-bleed content; caller owns scrim + panel |
| `confirm()` (not ours) | `alert-dialog` via `OverlayHost` | `@layer components` rules in `styles/base.css` |
| `packages/ui` `Popover` | — | shared popover chrome (wallet profile menu, dashboard pid menu) |

### Dashboard — `apps/dashboard/src/shared/ui/`

| Primitive | ui-sdk part | Skin lives in |
| --- | --- | --- |
| `Button` / `MiniButton` | `button` | `buttonVariants` cva: 7 variants × 5 sizes, `focus-ring` |
| `Input` (`FIELD` string) | `input` | `inputClass` |
| `Textarea` | `textarea` | `inputClass` + `h-auto min-h-20 py-2` |
| `Label` | `label` | `text-xs` |
| `Switch` | `switch` + `switch-thumb` | 20×36 pill |
| `Dialog` | `dialog` + `dialog-content` | scrim + centered card panel |
| `Segmented` / `SegmentedItem` | `segmented-control` + `segmented-control-item` | `flex w-fit` track + same item class list |
| `confirm()` (not ours) | `alert-dialog` via `OverlayHost` | `@layer components` rules in `index.css` |

### Confirmation

`confirm({ title, description?, confirmLabel?, cancelLabel? })` from
`@ui-sdk/react/alert-dialog`, with `<OverlayHost />` mounted once in each app's
`App.tsx`. It resolves `true` on the agreeing answer and `false` on Cancel,
Escape or a refused dismissal, so a screen reads:

```ts
if (!(await confirm({ title: "Disconnect …?", confirmLabel: "Disconnect" }))) return;
```

The dialog paints itself, so its brand skin is CSS in each app's
`@layer components` block: card surface, border, radius, the dim (`confirm()`
renders no backdrop — a `100vmax` shadow spread provides it) and the two closes
as our outline / destructive pair. Never `window.confirm`: it blocks the tab and
cannot be styled (CI-guarded).

Everything screen-facing keeps importing through `workspace/ui.tsx` /
`shared/ui/kit.tsx`; the wrappers are internal.

---

## 4. The default-skin constraint (learned the hard way)

`@ui-sdk/core/web.css` is not a reset — it is an opinionated skin: `button` gets
`height: 2rem`, inline padding, a border, a hover fill and centered flex; `input`
gets the same 32px height; `segmented-control-item` gets a fixed height.

Because it lands in `@layer components` (below Tailwind utilities), utilities
win where the caller sets them — but **a property the caller never sets leaks**.
That is how the wallet sheet scrim collapsed from a full-screen dim to a 32px
strip: a fixed `height` beats `inset: 0`.

Therefore each app carries one reset block, in the *same* `components` layer but
imported after the ui-sdk sheet:

- `apps/wallet/src/shared/styles/base.css`
- `apps/dashboard/src/index.css`

regenerating "no skin" for `[data-slot="button"]`, `[data-slot="input"]`,
`[data-slot="textarea"]`, `[data-slot="segmented-control-item"]` (and whoever
joins next). Adding a new ui-sdk part means adding it there **before** wrapping
it.

Two further lessons from the same file:

- **Do not map `--ui-*` onto brand tokens globally.** Doing so re-enables every
  ui-sdk declaration that was previously invalid, including bare element rules
  the app never opted into: `a { color: var(--ui-foreground) }` turned the
  wallet footer links from muted grey to near-white (2 083 changed pixels). The
  alert dialog is skinned explicitly instead; it needs no variables.
- **An inline-level part moves the row.** `inline-flex` on a scrolling track
  aligns to the baseline of the line box, dropping the control ~20px. The
  dashboard track is `flex w-fit` for that reason (same geometry as the plain
  `<div>` it replaced).

---

## 5. Props at the boundary

Call sites are not rewritten to ui-sdk's event shapes. Each wrapper keeps the
props its screens already use:

- wallet `Pressable` = `onPress` + `accessibility*` (RN-shaped, unchanged);
- wallet/dashboard `Button` = native `onClick` (`MouseEvent<HTMLButtonElement>`),
  with the ui-sdk props applied inside the wrapper;
- dashboard `Input`/`Textarea` = native `value`/`onChange` (so `register()`,
  `defaultValue`, refs and number fields keep working);
- `FIELD`/`inputClass` stays an exported class string, so raw `<select>` and the
  handful of raw `<input>` call sites are untouched.

Rule: the wrapper absorbs the impedance, the screen does not.

---

## 6. What stays ours (and why)

| Piece | Reason |
| --- | --- |
| `NumberField` + `parseAmountInput` | Grouped IDR/USD formatting while typing, tested (`numberInput`); ui-sdk's Number Input does not guarantee the same grouping. |
| `ScrollArea` (wallet) | Native scroll + themed scrollbar in `base.css`; nothing to add. |
| `Sparkline`, `AsciiRidges`, `BrandMark` | Data viz and brand art, not controls. |
| `Section`, `Card`, `ListRow`, `Table`, `Badge`, `PageHeader` | Pure layout/paint, zero behavior. |
| `Select` (dashboard) | A native OS menu is the deliberate picker for short lists; ui-sdk's Select is a searchable listbox (different UI). |
| `Field` family (dashboard) | Present but unused: every form wraps its control in a `<label>`, which already names it. No `FieldControl` call site exists yet, so there is nothing to wire. |
| `packages/react-embed` | Published, renders inside a host page: style-free and dependency-free by contract. |
| `packages/ui` `Popover` | Shared by both apps; owns the click-catching scrim the ui-sdk popover has no part for (its `alert-dialog-backdrop` is a different widget). Adopting it would keep our scrim and only swap the anchoring maths — deferred, see §7. |

---

## 7. Remaining work

1. `packages/ui` `Popover` → ui-sdk popover parts. Blocked on the scrim: the
   ui-sdk popover renders no backdrop, so the migration would either drop the
   dim or keep our own overlay — re-decide together with a design call.
2. Dashboard `Select` → `ComboBox`/`Select` only if a short list ever needs
   search; today the OS menu is the cheaper, keyboard-native answer.
3. Dashboard `Field`/`FieldControl` once a form actually needs
   `aria-describedby` wiring (raw `FIELD` inputs inside `<label>` are already
   labelled; moving them is churn).

Done in the v6 pass (was on this list): `window.confirm` → ui-sdk alert dialog
(6 sites: 4 wallet, 2 dashboard), dashboard `Segmented` → `SegmentedControl`,
CI guard for hand-written dialogs/portals/`window.confirm`.

---

## 8. Acceptance criteria

A change under §3 is done when all of these hold:

1. `pnpm typecheck` clean; `node --test test/*.test.mjs` clean in both apps
   (wallet 208, dashboard 30 at the time of writing).
2. **Pixel parity**: the same route, viewport and emulated
   `prefers-reduced-motion: reduce` renders a screenshot identical to the
   pre-change build (`captureScreenshot` over CDP; only the animated ridges
   canvas may differ, <0.1% of pixels). Measured for the v6 pass at 430×900,
   canvas hidden: wallet sign-in 6 px (its own noise floor is 0-6 px), wallet
   sheet 0 px, dashboard sign-in 0 px, dashboard segmented track 0 px.
3. No new class list: the cva table or the class string moves with the wrapper,
   it does not get rewritten.
4. The AGENTS inventory table lists the new primitive (or the part it wraps).

---

## 9. Risks

- **Beta API.** `@ui-sdk/react` is `0.1.0-beta.13`; parts marked *experimental*
  (`label`, `segmented-control`) can change. Mitigation: every part is behind a
  wrapper, so a breaking change is one file per app.
- **Invisible skin leakage.** A part whose default size/border is not reset will
  silently resize a caller. Mitigation: §4 reset, and pixel parity in CI-ish
  review before merging a primitive change.
- **Event-shape drift.** Screens keep native handler types; if a future part's
  handler needs ui-sdk's action details, absorb it in the wrapper, never in the
  screen.
- **Unstyled parts we do not wrap.** `confirm()`'s alert dialog has no skin of
  its own beyond ui-sdk defaults and renders no backdrop; it relies on the CSS
  block in each app. If ui-sdk renames those slots, the dialog goes flat instead
  of failing loudly — check it visually when bumping the beta.
- **`window.confirm` is gone.** A confirmation is now async, so a call site must
  `await` it inside an `async` handler. Sites that fire it from a sync `onClick`
  keep working (the handler returns a promise nobody awaits), but the captured
  state is the one at call time.
