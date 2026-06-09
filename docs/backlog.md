# Backlog

Post-MVP candidates, roughly ordered. Discussed 2026-06-09 after the first
production deploy. Items move out of here into plans/ADRs when picked up.

| # | Item | Size | Server? | Status |
|---|---|---|---|---|
| 1 | Passphrase gate (access control) | S | yes | **in progress** — ADR-0005 |
| 2 | Signaling rate limits | S | yes | **in progress** — ADR-0005 |
| 3 | Safety-number verification (threat model B) | M | no | open |
| 4 | Device pickers in Pre-join | S–M | no | open |
| 5 | Connection-quality indicator + reconnect UX | M | no | open |
| 6 | Open-tab ring on peer-joined | S | no | open |
| 7 | PWA / installable | S+ | no | open |
| 8 | Web Push "ringing" (cold notify) | L | yes | open — needs ADR (breaks statelessness) |

## Notes per item

1. **Passphrase gate.** The app is publicly reachable and mints TURN credentials
   to anyone who joins — a stranger can burn relay bandwidth. A shared
   passphrase, checked server-side before `joined`/creds, closes that while
   keeping "no accounts". See ADR-0005.
2. **Rate limits.** Public `/ws` endpoint on a small shared box: cap concurrent
   sockets per IP, message rate per connection, frame size, and passphrase
   attempts. Complements #1: passphrase = authorization, limits = resource
   protection. See ADR-0005.
3. **Safety numbers.** Detects a compromised/MITM signaling server: derive a
   short code from both DTLS fingerprints, both Peers compare verbally in-call
   (Signal-style). Client-only; converts "trust the server" into "verify".
   The flagship privacy upgrade (threat model B in CONTEXT.md).
4. **Device pickers.** `enumerateDevices()` dropdowns in Pre-join (the lobby is
   the natural home), `deviceId` constraints + `replaceTrack` for mid-call
   switching, persisted per device in localStorage.
5. **Quality indicator.** Poll `getStats()` (~2s): RTT, packet loss, bitrate →
   good/shaky/bad tiers in the status pill; honest reconnect narration
   ("Reconnecting… → Rejoin"); show direct-vs-relayed as a diagnostic.
6. **Open-tab ring.** If the callee's tab is already open in Waiting, play a
   ringtone + browser Notification + title flash on `peer-joined`. No server
   change, no metadata. The cheap 80% of "ringing".
7. **PWA.** Manifest (brand icon, standalone) + minimal service worker. Keep the
   SW nearly cache-free at first. Prerequisite for iOS web push (#8).
8. **Web Push ringing.** Real cold-start notify: service worker + VAPID +
   stored subscriptions. Trades away the no-DB/stateless design and adds
   presence metadata — deliberate ADR-sized decision, after #7.
