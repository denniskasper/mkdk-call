# Backlog

Post-MVP candidates, roughly ordered. First captured 2026-06-09 after the
production deploy; items 4–6 sharpened in a second grill session the same day.
Items move out of here into plans/ADRs when picked up.

| # | Item | Size | Server? | Status |
|---|---|---|---|---|
| 1 | Passphrase gate (access control) | S | yes | **shipped** — ADR-0005, `4b97f81` |
| 2 | Signaling rate limits | S | yes | **shipped** — ADR-0005, `4b97f81` |
| 3 | Safety-number verification (threat model B) | M | no | **shipped** |
| 4 | Device pickers: mic + camera + speaker | M | no | **shipped** |
| 5 | Stats panel on the status pill | M | no | **shipped** |
| 6 | Video quality presets (Auto / Saver / HD) | S–M | no | **shipped** |
| 7 | Open-tab ring on peer-joined | S | no | **shipped** |
| 8 | PWA / installable | S+ | no | open |
| 9 | Web Push "ringing" (cold notify) | L | yes | open — needs ADR (breaks statelessness) |

## Notes per item

3. **Safety numbers.** Detects a compromised/MITM signaling server: derive a
   short code from both DTLS fingerprints, both Peers compare verbally in-call
   (Signal-style). Client-only; converts "trust the server" into "verify".
   The flagship privacy upgrade (threat model B in CONTEXT.md).
4. **Device pickers** *(grill: covers "headphones/mic on the jack")*. Three
   dropdowns in Pre-join — microphone, camera, **audio output** (`setSinkId`;
   hidden on iOS Safari where unsupported — iOS routes audio at OS level).
   Browsers select *devices*, never physical ports; the OS maps the jack.
   Persisted per device (localStorage), mid-call switching via `replaceTrack`
   / `setSinkId`. Labels require a granted permission first (enumerate after
   `getUserMedia`); react to `devicechange`.
5. **Stats panel** *(grill: absorbs "show bitrate/usage"; supersedes the old
   quality-indicator item)*. Tap the status pill to expand a small panel:
   live bitrate ↑↓, **cumulative data used (MB)**, RTT, packet loss, and
   direct-vs-relay. Source: `getStats()` polling (~2s). Collapsed by default —
   that is the "optional" display. Honest reconnect narration stays in scope
   ("Reconnecting… → Rejoin" instead of an eternal spinner).
6. **Quality presets** *(grill)*. Small menu in Pre-join + in-call: **Auto**
   (today's adaptive behavior) / **Data saver** (hard cap ~300 kbps +
   `scaleResolutionDownBy`) / **HD** (prefer 720p+, high cap). Controls the
   **outgoing** stream only (each side rules their own camera); persisted per
   device. Implementation: `RTCRtpSender.setParameters` (maxBitrate, scaling) +
   capture constraints; no signaling change.
7. **Open-tab ring.** If the callee's tab is already open in Waiting, play a
   ringtone + browser Notification + title flash on `peer-joined`. No server
   change, no metadata. The cheap 80% of "ringing".
8. **PWA.** Manifest (brand icon, standalone) + minimal service worker. Keep the
   SW nearly cache-free at first. Prerequisite for iOS web push (#9).
9. **Web Push ringing.** Real cold-start notify: service worker + VAPID +
   stored subscriptions. Trades away the no-DB/stateless design and adds
   presence metadata — deliberate ADR-sized decision, after #8.

## Considered & rejected

- **Remote control / "Fernwartung"** (grill 2026-06-09). A browser tab cannot
  inject mouse/keyboard into the other peer's OS — hard security boundary, not
  a missing feature. True control needs a native agent on the controlled
  machine, i.e. revising ADR-0002 (browser-first) for a large, per-platform
  project. The browser-feasible middle ground (a remote *pointer* drawn over
  the share via data channel, visible to the sharer only inside their call
  window) was also passed on: screen share + voice guidance already covers the
  real support scenarios. Note: *handover* of who shares needs no feature —
  both Peers already have the Share button.
