# Clean, neutral design language (Apple/Meet/Notion); retire "Private Line"

The first UI shipped with a deliberately distinctive **"Private Line"** look:
warm-black canvas, an acid-lime "signal" accent, characterful type (Bricolage
Grotesque + Martian Mono), and a mono "Call Manifest" panel — a refined-cypherpunk
identity. We are **replacing it** with a clean, neutral, premium style inspired by
**Apple, Google Meet, and Notion**.

**Why.** The product's pitch is "more private than Teams/Discord/Meet **without
feeling like a niche tool**." The cypherpunk styling pulls the other way — it reads
as a fringe/hacker utility, which undercuts the trust and everyday-approachability
that actually persuade someone to switch. Calm, premium, mainstream-familiar
surfaces communicate "trustworthy and serious" better than an edgy one does. The
privacy *substance* (E2E, P2P, no account, no media server) stays front-and-centre;
only its *styling* changes.

**What was decided** (grill-with-docs, 2026-06-09 — see the
[redesign plan](../plans/2026-06-09-redesign-clean-modern.md)):

- **Full reskin** to clean/neutral — retire lime, Bricolage, Martian Mono, the Manifest.
- **Light + dark** via `prefers-color-scheme` + a persisted manual toggle.
- **Always-dark video stage** in both themes (Meet pattern — video reads best on dark);
  only the chrome follows the theme.
- **Monochrome + semantic colour only** — grayscale UI, black/white primary actions,
  colour reserved for connection status and destructive actions. Deliberately **no
  corporate-blue brand wash** (that is precisely the Teams/Zoom/Meet tell we avoid).
- **System font stack** — no web fonts at all (also removes a third-party/self-host
  surface and is the fastest, most native-feeling choice).
- **New Pre-join state** (Meet-style preview before entering; see `CONTEXT.md`).
- **Immersive 1:1 in-call** (remote fills, self-view PIP, auto-hiding controls) and
  **restrained motion**.

## Alternatives considered

- **Keep "Private Line."** Most memorable and uniquely ours, but signals "fringe
  tool" — the opposite of the trust we need. Rejected.
- **Evolve, keep one signature** (e.g. retain the lime accent or the Manifest as a
  trust badge). A middle path, but half-measures here tend to read as neither
  distinctive nor clean. Rejected in favour of a clean break.
- **Single brand accent (blue / indigo).** Cleaner than today, but blue is the
  exact corporate-video-app signal we are trying to *not* be. Rejected for
  monochrome + semantic.

## Consequences

- A near-total rewrite of `src/client/style.css` and `index.html`, and a flow
  change in `main.ts` (the Pre-join state defers `join` until the user clicks Join).
  The signaling server is unaffected.
- The Playwright browser tests must thread the new **Pre-join → Join** step before
  asserting Waiting/Connected, plus a new "no room slot until Join" assertion.
- Three `@fontsource` dependencies are dropped.
- We trade a memorable, ownable identity for mainstream familiarity. If the
  distinctiveness is missed later, a single restrained accent can be reintroduced
  on top of the neutral base without another ground-up rewrite.
- Reversible in principle, but at the cost of redoing the stylesheet — hence this
  record.
