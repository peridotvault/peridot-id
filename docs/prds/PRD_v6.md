# PRD v6 — ui-sdk as the interaction layer

**Version:** 6.0
**Status:** Implemented (wallet + dashboard primitives); remaining call-site moves listed in §7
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
`[data-slot="textarea"]` (and whoever joins next). Adding a new ui-sdk part
means adding it there **before** wrapping it.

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
| `Segmented` (dashboard) | The screen API is `<SegmentedItem active>` children; ui-sdk's control is value-based, so adopting it means rewriting every caller's markup. Tracked in §7. |
| `packages/react-embed` | Published, renders inside a host page: style-free and dependency-free by contract. |
| `packages/ui` `Popover` | Shared by both apps, owns the anchored-menu chrome. Candidate for an ui-sdk wrap (§7). |

---

## 7. Remaining work

1. `packages/ui` `Popover` → ui-sdk popover/menu parts (two apps, one owner).
2. Dashboard `Segmented` → `SegmentedControl` + items (needs the value-based
   call-site rewrite; visual parity must be re-verified).
3. Dashboard `Field` family → `Field`/`FieldLabel`/`FieldDescription` **together
   with** moving raw `FIELD` inputs to `FieldControl`; wrapping `Field` alone
   wires nothing, so it was left out.
4. `window.confirm` (5 wallet call sites) → `Alert Dialog`.
5. Guard: fail CI if `role="dialog"`, `createPortal(`, `onKeyDown` for
   Escape/arrows appears outside the two design-system folders.

---

## 8. Acceptance criteria

A change under §3 is done when all of these hold:

1. `pnpm typecheck` clean; `node --test test/*.test.mjs` clean in both apps
   (wallet 208, dashboard 30 at the time of writing).
2. **Pixel parity**: the same route, viewport and emulated
   `prefers-reduced-motion: reduce` renders a screenshot identical to the
   pre-change build (`captureScreenshot` over CDP; only the animated ridges
   canvas may differ, <0.1% of pixels).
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
