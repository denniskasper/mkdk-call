# mkdk-call

A self-hosted, **end-to-end-encrypted 1:1** voice / video / screen-share call app.
Media flows peer-to-peer over WebRTC (DTLS-SRTP) — **no provider is ever in the
media path**. The only server roles are a thin signaling service and a TURN relay
(which sees ciphertext only), both self-hosted.

- **Glossary:** [`CONTEXT.md`](./CONTEXT.md)
- **Architecture decisions:** [`docs/adr/`](./docs/adr/)
- **Build plan:** [`docs/plans/2026-06-09-mvp-implementation.md`](./docs/plans/2026-06-09-mvp-implementation.md)

## Status

MVP implemented and tested (audio + video, mute, camera toggle, screen share,
hang-up, connection-status indicator, Call Link flow, TURN relay). Remaining step
is the first production deploy. See the [build plan](./docs/plans/2026-06-09-mvp-implementation.md).

## Quick start

```bash
pnpm install
pnpm dev           # Vite client (:5173) + ws signaling server (:8080)
```

Open `http://localhost:5173`, **Create a call**, and open the link in a second tab
for a full local loopback test — no TLS, STUN, or TURN required (`http://localhost`
is a secure context, and two tabs connect over host candidates).

> If `:8080` is taken, run `SIGNALING_PORT=<port> pnpm dev` (the Vite proxy reads
> the same variable).

## Architecture

- **Client** (`src/client/`): vanilla TS + Vite. `call.ts` drives one
  `RTCPeerConnection` with the WebRTC **perfect-negotiation** pattern (handles
  glare and screen-share renegotiation); `signaling.ts` is the WS client;
  `media.ts` wraps getUserMedia/getDisplayMedia.
- **Server** (`src/server/`): Node + `ws`. A dumb relay — pairs the two Peers in a
  room (`rooms.ts`), enforces the 2-Peer cap, and mints time-limited coturn
  credentials (`turn.ts`). In production it also serves the built client.
- **Shared** (`src/shared/messages.ts`): the signaling message contract.

## Testing

```bash
pnpm test            # typecheck + signaling + two-peer call + in-call controls
pnpm test:signaling  # hermetic WS room/relay/occupancy test
pnpm test:e2e        # two browser contexts establish a live call (needs pnpm dev)
pnpm test:controls   # mute / camera / screen-share / hang-up
pnpm test:relay      # force-relay through coturn (needs Docker)
```

The browser tests use Playwright's programmatic API with synthetic media (no
hardware). `pnpm test:e2e` / `test:controls` expect a dev server on `:5173`.

## Deploy

```bash
docker build -f deploy/Dockerfile -t mkdk-call .   # multi-stage; runtime is just Node + dist/
docker compose -f deploy/docker-compose.yml up     # app + coturn (needs TURN_SECRET; see .env.example)
```

One Dokploy app at `call.denniskasper.dev` (Cloudflare **DNS-only**) + a `coturn`
host-network stack at `turn.denniskasper.dev`. The `TURN_SECRET` is shared between
the app and coturn via Dokploy env — never hardcoded. See
[`docs/adr/0003`](./docs/adr/0003-deploy-on-dokploy-dns-only.md).
