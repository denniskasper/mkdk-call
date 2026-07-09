# Backlog

Post-MVP candidates, roughly ordered. First captured 2026-06-09 after the
production deploy; items 4–6 sharpened in a second grill session the same day.
Items move out of here into plans/ADRs when picked up.

| #   | Item                                        | Size | Server? | Status                              |
| --- | ------------------------------------------- | ---- | ------- | ----------------------------------- |
| 1   | Passphrase gate (access control)            | S    | yes     | **shipped** — ADR-0005, `4b97f81`   |
| 2   | Signaling rate limits                       | S    | yes     | **shipped** — ADR-0005, `4b97f81`   |
| 3   | Safety-number verification (threat model B) | M    | no      | **shipped**                         |
| 4   | Device pickers: mic + camera + speaker      | M    | no      | **shipped**                         |
| 5   | Stats panel on the status pill              | M    | no      | **shipped**                         |
| 6   | Video quality presets (Auto / Saver / HD)   | S–M  | no      | **shipped**                         |
| 7   | Open-tab ring on peer-joined                | S    | no      | **shipped**                         |
| 8   | PWA / installable                           | S+   | no      | **shipped**                         |
| 9   | Web Push "ringing" (cold notify)            | L    | yes     | **rejected** 2026-06-10 — see below |
| 10  | Background Blur (outgoing video)            | M    | no      | **shipped** 2026-07-08 — ADR-0006   |
| 11  | Screen Share keeps the face (2nd track)     | M    | no      | **shipped** 2026-07-09 — ADR-0007   |

## Notes per item

(Bullets keep explicit `#N` labels — an ordered list gets renumbered by the
formatter and drifts from the table.)

- **#3 Safety numbers.** Detects a compromised/MITM signaling server: derive a
  short code from both DTLS fingerprints, both Peers compare verbally in-call
  (Signal-style). Client-only; converts "trust the server" into "verify".
  The flagship privacy upgrade (threat model B in CONTEXT.md).
- **#4 Device pickers** _(grill: covers "headphones/mic on the jack")_. Three
  dropdowns in Pre-join — microphone, camera, **audio output** (`setSinkId`;
  hidden on iOS Safari where unsupported — iOS routes audio at OS level).
  Browsers select _devices_, never physical ports; the OS maps the jack.
  Persisted per device (localStorage), mid-call switching via `replaceTrack`
  / `setSinkId`. Labels require a granted permission first (enumerate after
  `getUserMedia`); react to `devicechange`.
- **#5 Stats panel** _(grill: absorbs "show bitrate/usage"; supersedes the old
  quality-indicator item)_. Tap the status pill to expand a small panel:
  live bitrate ↑↓, **cumulative data used (MB)**, RTT, packet loss, and
  direct-vs-relay. Source: `getStats()` polling (~2s). Collapsed by default —
  that is the "optional" display. Honest reconnect narration stays in scope
  ("Reconnecting… → Rejoin" instead of an eternal spinner).
- **#6 Quality presets** _(grill)_. Small menu in Pre-join + in-call: **Auto**
  (today's adaptive behavior) / **Data saver** (hard cap ~300 kbps +
  `scaleResolutionDownBy`) / **HD** (prefer 720p+, high cap). Controls the
  **outgoing** stream only (each side rules their own camera); persisted per
  device. Implementation: `RTCRtpSender.setParameters` (maxBitrate, scaling) +
  capture constraints; no signaling change.
- **#7 Open-tab ring.** If the callee's tab is already open in Waiting, play a
  ringtone + browser Notification + title flash on `peer-joined`. No server
  change, no metadata. The cheap 80% of "ringing".
- **#8 PWA.** Manifest (brand icon, standalone) + minimal service worker. Keep
  the SW nearly cache-free at first. Stands on its own since #9 was rejected: a
  standalone install gives the parked permanent line a durable home and makes
  the #7 Ring more dependable.
- **#10 Background Blur** _(grill 2026-07-08; term in CONTEXT.md)_. On/off
  toggle, one tuned strength — no levels, no virtual backgrounds (the
  segmentation mask would be reusable if that ever comes). Toggle in Pre-join +
  in-call settings panel, persisted per device (`mkdk-blur`) — the
  quality-preset pattern. MediaPipe selfie segmentation, fully self-hosted:
  first client runtime dep + model committed to the repo (ADR-0006);
  lazy-loaded on first enable, so a Peer who never blurs downloads nothing.
  One cross-browser canvas pipeline (`captureStream` → `replaceTrack`);
  offered on every device, no UA gating. Rules: **fails closed** mid-Call
  (camera off + notice — never expose the room blur was hiding);
  enable-failure reverts the toggle with a note; never applies to screen share
  (a share that ends restores the _blurred_ track); camera-off pauses
  segmentation; a camera device switch re-pipes the source (outgoing canvas
  track unchanged); quality presets apply capture constraints to the
  **source** camera track (the canvas capture track is not backed by a
  camera — it carries a generated label/deviceId, so hints on it are no-ops).
  Outgoing Media only; no signaling change.
- **#11 Screen Share keeps the face** _(grill 2026-07-09; term in CONTEXT.md)_.
  The screen travels as a **second video track** in a fixed slot
  (voice / camera / screen — ADR-0007); the camera sender is never touched by
  sharing, so the old remember-and-restore dance and its device-switch + blur
  special cases disappear. Receiver: the screen owns the stage, the sharer's
  face joins as a second thumbnail beside the self-view (hidden while the
  sharer sends no camera at all — audio-only or inactive slot; a _disabled_
  camera shows black, same as the main view); no swap/pin in v1. Bandwidth: while sharing, the
  camera self-caps to thumbnail quality (it is only a PiP) and the screen gets
  `contentHint: 'detail'`, adaptive in Auto/HD, capped (~1 Mbps) in Saver;
  share end re-applies the camera preset. Both Peers may share simultaneously
  (the slot is bidirectional). Audio-only Peers can share — the pre-created
  trackless camera slot keeps the mapping deterministic. Sharer keeps no local
  screen preview (pressed button + browser indicator suffice). No signaling or
  server change.

## Considered & rejected

- **Web Push "ringing" / cold-start notify** (#9, rejected 2026-06-10). Breaks
  two founding constraints at once. _Statelessness:_ the Signaling Server holds
  nothing today but in-memory rooms; Web Push needs durably stored push
  subscriptions (endpoint + keys, per Peer) plus a VAPID key pair — the first
  database, and the first record tying a browser to a private line.
  _Metadata:_ every cold ring routes through Google/Mozilla/Apple push
  infrastructure, telling third parties who is called and when — the exact
  metadata threat model C aims to hide, even with encrypted payloads. And the
  gap it covers shrank: #7 rings any open tab, #8 makes keeping the line
  parked natural, and the truly-closed-app case is solved out-of-band on the
  same channel the Call Link travelled. Revisit (as an ADR) only if real usage
  shows missed calls are a constant pain after #8 ships.
- **Remote control / "Fernwartung"** (grill 2026-06-09). A browser tab cannot
  inject mouse/keyboard into the other peer's OS — hard security boundary, not
  a missing feature. True control needs a native agent on the controlled
  machine, i.e. revising ADR-0002 (browser-first) for a large, per-platform
  project. The browser-feasible middle ground (a remote _pointer_ drawn over
  the share via data channel, visible to the sharer only inside their call
  window) was also passed on: screen share + voice guidance already covers the
  real support scenarios. Note: _handover_ of who shares needs no feature —
  both Peers already have the Share button.
