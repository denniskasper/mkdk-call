# Peer-to-peer WebRTC, no media server

For a 1:1 private call app, Media flows **directly between the two Peers** over
WebRTC (DTLS-SRTP encrypted), so no server can ever access call content. The only
server roles are a thin **Signaling Server** (connection setup only) and a **TURN
Relay** (encrypted-ciphertext fallback when a direct path is impossible) — both
self-hosted on the user's VPS, including STUN (no public/Google STUN, to keep IP
metadata on our own box).

We deliberately reject the SFU / server-routed model used by Discord, Teams, and
group Jitsi: it places a provider in the media path and breaks easy end-to-end
encryption — the exact thing this project exists to avoid.

## Consequences

- **1:1 only.** Group calling (3+) would force an SFU and require revisiting this decision.
- The Signaling Server sits behind a small WebSocket **message contract**, so its
  implementation language (chosen: **Node.js + `ws`**) is low lock-in and can be
  swapped without touching the client.
- TURN relays consume the VPS's bandwidth for the minority of calls that can't go direct.
