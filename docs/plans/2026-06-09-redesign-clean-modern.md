# mkdk-call — clean/modern redesign plan

_2026-06-09_

Pivot the UI from the distinctive **"Private Line"** look (warm-black + acid-lime,
Bricolage / Martian Mono, the "Call Manifest") to a **clean, neutral, premium**
style inspired by Apple, Google Meet, and Notion. The product/architecture is
unchanged — this is a reskin plus one new flow state (**Pre-join**, see
`CONTEXT.md`). Decisions below were locked in a grill-with-docs session.

To record: **ADR-0004** — the design-language pivot (reverses a deliberate,
documented look; a real trade-off of memorable-distinctive vs trustworthy-mainstream).

---

## 1. Design system

- **Theme:** full **light + dark** driven by `prefers-color-scheme`, plus a
  **persisted manual toggle** (`data-theme` on `<html>`, saved to `localStorage`).
- **Stage:** the in-call video stage is **always dark** in both themes; only the
  surrounding chrome (bars, panels, landing) follows light/dark.
- **Color:** **monochrome + semantic only.** Grayscale UI; primary actions solid
  black (light) / white (dark); color reserved for status and destructive.
- **Type:** **system font stack** — no web fonts (drop the three `@fontsource`
  deps). `font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", Roboto, system-ui, sans-serif`.
- **Motion:** restrained — 150–250ms transitions, gentle entrance fades, idle-fade
  controls, subtle hover/press. Respect `prefers-reduced-motion`.
- **Shape/density:** generous rounding (~12–16px; pill control bar), Apple-leaning
  spacious padding.
- **Icons:** consistent SF-Symbols-style line icons (single stroke weight), inline SVG.

### Semantic tokens (CSS custom properties)

| token | light | dark | notes |
|---|---|---|---|
| `--bg` | `#fbfbfa` | `#0b0b0c` | app background |
| `--surface` | `#ffffff` | `#161618` | cards, bars |
| `--surface-2` | `#f4f4f3` | `#1f1f22` | insets, hovers |
| `--border` | `rgba(0,0,0,.10)` | `rgba(255,255,255,.12)` | hairlines |
| `--text` | `#1d1d1f` | `#f5f5f7` | primary |
| `--text-muted` | `#6e6e73` | `#a1a1a6` | secondary |
| `--action` / `--on-action` | `#1d1d1f` / `#fff` | `#ffffff` / `#0b0b0c` | primary button |
| `--stage` | `#0b0b0c` | `#0b0b0c` | always dark |
| `--ok` / `--warn` / `--danger` | `#34c759` / `#ff9f0a` / `#ff3b30` | (same) | status / hang-up |

---

## 2. Flow & screens

```
Landing ──(Create)──▶ Pre-join ──(Join)──▶ Waiting ──(peer)──▶ Connected
Open Call Link ─────▶ Pre-join ──(Join)──▶ Waiting/Connected
```

- **Landing** (light/dark): Apple-style hero — headline, short sub, **Create a
  call** CTA, and a quiet 3-point trust row (End-to-end encrypted · Peer-to-peer ·
  No account) with subtle icons.
- **Pre-join** (new): live self-preview, mic/cam toggles, **Join** button. The
  Peer occupies **no room slot** here — "Join" is the act of presenting the Call
  ID. (Natural home for device pickers later — still deferred.)
- **Waiting:** restyled; the copyable Call Link lives here.
- **In-call:** immersive — remote fills the dark stage, self-view as a rounded
  corner PIP, controls in a floating pill bar that **auto-hides on idle**; a quiet
  lock + "End-to-end encrypted" status cue.
- **Theme toggle:** small sun/moon control on the landing/top bar.

---

## 3. Architecture changes

- **`index.html`:** add the Pre-join section; theme-toggle button; refit markup to
  the new structure; keep stable element IDs where tests rely on them.
- **`style.css`:** rewritten around the token system + light/dark; remove the
  Private-Line styling.
- **`main.ts`:** add the Pre-join state. **Defer `signaling.join`** until the user
  clicks Join — on entry we acquire Media for *preview only* and show Pre-join;
  Join sends the `join` message. Mic/cam toggles in Pre-join pre-set track state
  carried into the Call. Add theme init/toggle (`data-theme` + `localStorage`).
- **Server:** unchanged. The 2-Peer slot is already taken on the `join` message,
  so deferring `join` to the Join click gives the "no slot until Join" semantics
  for free.
- **Fonts:** delete `@fontsource/*` imports and dependencies.

---

## 4. Test updates

The browser tests assume create→straight-into-call; the Pre-join step changes that.

- Update `tests/call.mjs`, `tests/controls.mjs`, `tests/relay.mjs`: after landing,
  go through **Pre-join → click Join** before asserting Waiting/Connected.
- New **Pre-join** assertions: self-preview renders; mic/cam toggles work in
  Pre-join; **no room slot is taken until Join** (e.g. a 3rd participant sitting in
  Pre-join is *not* rejected — `full` only fires when they press Join).
- Re-point selectors as markup changes; keep `pnpm test` green.

---

## 5. Build sequence

- **R0 — Tokens & theming.** Token system, light/dark + toggle, system fonts, drop
  `@fontsource`. _Done when:_ existing screens render correctly in both themes,
  no lime/old fonts remain.
- **R1 — Landing.** Hero + trust row, both themes.
- **R2 — Pre-join + flow.** New screen; defer `join` to the Join click. _Done
  when:_ open link → preview → Join → Waiting/Connected.
- **R3 — In-call.** Immersive stage, PIP, auto-hiding pill controls, monochrome,
  encryption cue.
- **R4 — Waiting / toast / status / icons** reskin.
- **R5 — Tests.** Update flows + add Pre-join assertions; full suite green.
- **R6 — Polish.** Motion, responsive, a11y (focus states + WCAG-AA contrast in
  both themes), `prefers-reduced-motion`.

---

## 6. Risks & notes

- **Contrast/a11y:** monochrome needs careful gray steps to hit AA in both themes;
  verify focus-visible states and that auto-hiding controls stay keyboard/touch
  reachable.
- **ADR-0004** records the pivot.
- **Still deferred:** device pickers (Pre-join leaves room for them), safety-number
  verification, Tor, group calls.
