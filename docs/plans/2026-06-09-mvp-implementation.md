# mkdk-call — MVP implementation plan

_2026-06-09_

End-to-end-encrypted 1:1 voice/video/screen-share over P2P WebRTC. No provider in
the media path. See `CONTEXT.md` for the glossary and `docs/adr/` for the locked
architecture decisions. This plan turns those decisions into a concrete build.

---

## 1. Stack & repo layout

- **Language:** TypeScript end-to-end.
- **Package manager:** **pnpm** — pinned via the `packageManager` field in
  `package.json` and activated with Corepack, for reproducible installs locally,
  in CI, and in the Docker build.
- **Frontend:** vanilla TS (no framework), bundled with **Vite**. WebRTC via the
  native browser APIs (`RTCPeerConnection`, `getUserMedia`, `getDisplayMedia`).
- **Signaling server:** Node.js + **`ws`**. In production the *same* Node process
  serves the built frontend (`dist/`) and the `/ws` endpoint → one Dokploy app.
- **TURN/STUN:** self-hosted **`coturn`** (separate container, host networking).
- **No database.** Rooms live in memory; Call IDs are client-generated.

```
mkdk-call/
├── CONTEXT.md
├── README.md
├── docs/{adr,plans}/
├── package.json
├── tsconfig.json
├── vite.config.ts                 # dev server proxies /ws → :8080
├── index.html
├── src/
│   ├── client/                    # frontend (vanilla TS)
│   │   ├── main.ts                # entry: routing, link generation, UI wiring
│   │   ├── call.ts                # RTCPeerConnection + perfect negotiation
│   │   ├── signaling.ts           # WS client (the message contract)
│   │   ├── media.ts               # getUserMedia / getDisplayMedia, track swap
│   │   └── ui/                     # DOM, controls, status indicator, styles
│   └── server/
│       ├── index.ts               # http static + ws upgrade
│       ├── rooms.ts               # Call ID pairing, 2-peer occupancy cap
│       └── turn.ts                # time-limited coturn REST credentials
├── deploy/
│   ├── Dockerfile                 # multi-stage: vite build → node runtime
│   ├── docker-compose.yml         # app + coturn (for local + Dokploy)
│   └── turnserver.conf            # coturn config
└── .gitignore
```

---

## 2. The signaling message contract

This is the swappable seam (ADR-0001). JSON over a single WS connection per Peer.
The server is a dumb relay between the two Peers in a room — it never inspects SDP.

**Client → Server**
| type | payload | meaning |
|---|---|---|
| `join` | `{ callId }` | enter the room for this Call ID |
| `offer` / `answer` | `{ sdp }` | relayed verbatim to the other Peer |
| `candidate` | `{ candidate }` | ICE candidate, relayed verbatim |
| `bye` | — | leaving / hung up |

**Server → Client**
| type | payload | meaning |
|---|---|---|
| `joined` | `{ polite, iceServers }` | you're in; `polite` sets your negotiation role; `iceServers` carries time-limited TURN creds |
| `peer-joined` | — | the other Peer arrived → start negotiation |
| `peer-left` | — | the other Peer dropped |
| `full` | — | room already has 2 Peers → rejected (occupancy cap) |
| `offer` / `answer` / `candidate` | relayed | the other Peer's signaling |

**Negotiation:** use the WebRTC **Perfect Negotiation** pattern. The first Peer to
join is `polite: false`, the second `polite: true`. This cleanly handles glare and
— importantly — **renegotiation when screen-share toggles** a track mid-call.

> **As built:** offers and answers travel in a single `description` message
> (`{ description }`, distinguished by `description.type`); ICE in `candidate`
> messages. The server relays both verbatim. When the room fills to two, the
> server sends `peer-joined` to **both** Peers to kick off negotiation. The
> contract lives in `src/shared/messages.ts`.

**Keepalive:** WS ping/pong every ~25 s so the connection survives the whole call
(needed for ICE restart + screen-share renegotiation), independent of any proxy
idle timeout.

---

## 3. Build sequence

Each phase ends in something runnable. Phases 1–4 need **nothing but localhost** —
no TLS, no STUN/TURN, no deployment (see §4).

### Phase 0 — Scaffold
`package.json`, `tsconfig`, Vite, `ws`, lint/format. Dev scripts: `dev:server`
(tsx watch on the Node ws server, :8080) and `dev:client` (Vite, :5173, proxying
`/ws` → :8080).
**Done when:** `pnpm dev` serves a blank page and an empty WS connects.

### Phase 1 — Signaling server
`rooms.ts`: map `callId → Set<Peer>`, enforce the 2-Peer cap (`full`), relay
offer/answer/candidate to the *other* Peer, emit `peer-joined`/`peer-left`, assign
`polite`. Pure in-memory, no persistence.
**Done when:** two `wscat` clients joining the same Call ID see each other and
relay arbitrary messages; a third gets `full`.

### Phase 2 — The call connects (the milestone)
`media.ts` getUserMedia; `call.ts` RTCPeerConnection + perfect negotiation;
`signaling.ts` WS client. Render local + remote video; wire the connection-status
indicator off `connectionState`/`iceConnectionState`.
**Done when:** opening the same Call Link in **two browser tabs on `localhost`**
gives you a live two-way audio+video call (connected over host candidates, no
STUN/TURN involved).

### Phase 3 — In-call controls
Mute mic (`track.enabled`), toggle camera, hang up (`bye` + teardown), and
**screen share** via `getDisplayMedia` + `sender.replaceTrack()` (triggers
renegotiation through the perfect-negotiation path). **Feature-detect**
`getDisplayMedia` and hide the button where unsupported (iOS Safari).
**Done when:** all controls work between two tabs, screen-share swaps the outgoing
video and back.

### Phase 4 — Call Link UX
Generate a ~128-bit Call ID (`crypto.randomUUID()` ×2 or `getRandomValues`).
Landing screen → "Create a call" mints a link + copy button; opening a link shows
the **Waiting** state until the second Peer joins; handle `full` ("call is full")
and `peer-left` ("the other person left").
**Done when:** the full flow works from a generated link, two tabs, no manual setup.

### Phase 5 — coturn + real ICE config
`turn.ts`: issue **time-limited TURN credentials** (coturn `use-auth-secret`:
username = expiry timestamp, password = base64(HMAC-SHA1(secret, username))) and
deliver them in `joined.iceServers` — so no static TURN password ever ships in the
client. Run coturn locally via `docker-compose`.
**Done when:** with `iceTransportPolicy: 'relay'` forced, the call still connects —
proving the TURN path works (see §4, force-relay test).

### Phase 6 — Production packaging & deploy
Multi-stage `Dockerfile` (Vite build → slim Node serving `dist/` + `/ws`).
`docker-compose.yml` with the app + coturn. Wire as a Dokploy app from the Git
repo; add domains; DNS + firewall (§5).
**Done when:** a real cross-network call connects at `https://call.denniskasper.dev`.

### Phase 7 — Robustness & polish
ICE restart on disconnect (auto-reconnect), graceful error/retry UI, mobile
responsive layout, basic styling, autoplay-gesture handling (mobile Safari needs a
user gesture to start media).
**Done when:** a call survives a brief network blip and looks decent on a phone.

---

## 4. Local testing — yes, you can do almost all of it on one machine

**The good news:** browsers treat `http://localhost` (and `127.0.0.1`) as a
**secure context**, so camera/mic/`getDisplayMedia` all work **without TLS**. And
two WebRTC peers on the same machine connect directly over host/loopback ICE
candidates, so you **don't need STUN or TURN** to get a real call working locally.

### Tier 1 — Single machine, two tabs (your primary dev loop)
1. `pnpm dev` → open `http://localhost:5173`.
2. "Create a call", copy the link, open it in a **second tab** (or a second browser
   / an incognito window — each gets its own media).
3. You have a live 1:1 call between the two tabs. Covers Phases 1–4 end to end.

> One real webcam shared by two tabs is fine for testing. For hardware-free or
> repeatable runs, launch Chrome with
> `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`
> (synthetic camera/mic + auto-granted permissions).

### Tier 2 — Force the TURN relay (validates Phase 5)
Same machine won't *naturally* use TURN (host candidates win). To prove coturn
works: run coturn via `docker-compose`, then set
`{ iceTransportPolicy: 'relay' }` on the `RTCPeerConnection` (a debug flag). ICE is
now forced through the relay; if the call still connects, your TURN config + creds
are correct.

### Tier 3 — Two devices on your LAN (laptop ↔ phone, same WiFi)
This is the one friction point: the phone hits `http://<laptop-LAN-IP>:5173`, which
is **not** `localhost`, so the browser **blocks camera/mic** (insecure context).
Fix with a locally-trusted cert — **`mkcert`** to issue a cert for your LAN IP/host
and run Vite over HTTPS — or Chrome's
`--unsafely-treat-insecure-origin-as-secure` flag for quick checks.

### Tier 4 — Real cross-NAT (the only part that needs deployment)
Local testing can't exercise true NAT traversal / the TURN fallback under real
conditions. For that, deploy (Phase 6) and test **laptop on home WiFi ↔ phone on
cellular** — different networks force real ICE and, when needed, the relay.

### Optional — automated
Later, **Playwright** with fake media devices can script two browser contexts
joining a Call ID and assert `connectionState === 'connected'` — a fast regression
test for the whole signaling + connection path, headless in CI.

---

## 5. Deployment (per ADR-0003)

- **App:** Dokploy app from the Git repo, domain `call.denniskasper.dev`, HTTPS /
  Let's Encrypt, pointed at the Node port. **Leave the Cloudflare record grey
  (DNS-only)** — do *not* flip it to orange.
- **coturn:** host-networking container at `turn.denniskasper.dev` (grey). Open UFW
  for `3478/udp`, `3478/tcp`, and a small relay range (e.g. `49160-49200/udp`).
  TURNS (`5349/tls`) deferred.
- **Secrets:** coturn `static-auth-secret` set in Dokploy env, shared with the
  signaling server (it mints the time-limited creds). Nothing TURN-related is
  hardcoded in the client.
- Watch the box: it shares 2 CPU / 4 GB with ai-factory. Fine for 1:1; relayed
  calls cost bandwidth.

---

## 6. Security notes (what this does and doesn't guarantee)

- **Content:** fully E2E (DTLS-SRTP), P2P, never on any server. ✅
- **Signaling integrity:** the self-hosted server *could* in principle tamper with
  SDP (threat model A trusts it not to). Hardening = safety-number verification
  (threat model B), **deferred**.
- **Access:** the unguessable Call ID is the only gate; the 2-Peer cap blocks a
  third party from joining a live call. An optional passphrase/rotation can be
  added later.
- **Metadata:** with the grey record, no third party sees signaling. Peers still
  learn each other's IPs (inherent to P2P). Hiding that is the Tor roadmap (C).

---

## 7. Deferred (not in this MVP)

Safety-number verification (B) · Tor (C: onion signaling → media-over-Tor) ·
TURNS/TLS · ringing & presence · group calls · device pickers · recording ·
native (Tauri/Electron) shell.
