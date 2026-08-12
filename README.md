# mkdk-call

A self-hosted, **end-to-end-encrypted 1:1** voice / video / screen-share call app.
Media flows peer-to-peer over WebRTC (DTLS-SRTP) — **no provider is ever in the
media path**. The only server roles are a thin signaling service and a TURN relay
(which sees ciphertext only), both self-hosted.

- **Glossary:** [`CONTEXT.md`](./CONTEXT.md)
- **Architecture decisions:** [`docs/adr/`](./docs/adr/)
- **Backlog:** [`docs/backlog.md`](./docs/backlog.md)
- **Changelog:** [`CHANGELOG.md`](./CHANGELOG.md)
- **Build plan:** [`docs/plans/2026-06-09-mvp-implementation.md`](./docs/plans/2026-06-09-mvp-implementation.md)

## Status

MVP shipped and deployed to production (2026-06-09). Post-MVP items 1–8 have
landed since: passphrase gate, signaling rate limits, Safety Numbers, device
pickers, stats panel, quality presets, the open-tab Ring, and an installable
PWA. See [`docs/backlog.md`](./docs/backlog.md) for what is open, shipped, and
rejected.

## Versioning

[Semantic versioning](https://semver.org/), starting at **v0.1.0** (the
post-MVP state above). `package.json` is the single source of truth; the
landing page shows the running version (injected at build time) and releases
are tagged `vX.Y.Z`. Notable changes per version live in
[`CHANGELOG.md`](./CHANGELOG.md). Deploys track `main` (Dokploy redeploys on
push) — tags mark what a deploy contained, they don't trigger it.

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
  `media.ts` wraps getUserMedia/getDisplayMedia; `ring.ts` is the open-tab
  Ring (chime + notification + title flash when the other Peer joins).
  Installable PWA: `public/manifest.webmanifest` + a deliberately cache-free
  `public/sw.js` (icons rendered by `scripts/make-icons.mjs`).
- **Server** (`src/server/`): Node + `ws`. A dumb relay — pairs the two Peers in a
  room (`rooms.ts`), enforces the 2-Peer cap, and mints time-limited coturn
  credentials (`turn.ts`). In production it also serves the built client.
- **Shared** (`src/shared/messages.ts`): the signaling message contract.

## Testing

```bash
pnpm test            # typecheck + every suite below except relay
pnpm test:signaling  # hermetic WS room/relay/occupancy test
pnpm test:gate       # passphrase gate, rate limits, prod env guard (hermetic)
pnpm test:e2e        # two browser contexts establish a live call
pnpm test:controls   # mute / camera / screen-share / hang-up
pnpm test:prejoin    # Pre-join occupies no slot (third-tab cases)
pnpm test:features   # device pickers, quality presets, stats panel
pnpm test:media      # media-failure guidance + auto-recovery
pnpm test:safety     # Safety Number derivation + verification
pnpm test:ring       # open-tab Ring on peer-joined
pnpm test:pwa        # manifest contract, icons, no-cache service worker
pnpm test:link       # Call Link carries the Passphrase, linkification-safe
pnpm test:relay      # force-relay through coturn (needs Docker)
```

The browser tests use Playwright's programmatic API with synthetic media (no
hardware) and expect a dev server on `:5173`; `test:signaling` and `test:gate`
spawn their own servers on `:8123`–`:8126`.

## Deploy

```bash
docker build -f deploy/Dockerfile -t mkdk-call .   # multi-stage; runtime is just Node + dist/
docker compose -f deploy/docker-compose.yml up     # app + coturn (needs TURN_SECRET; see .env.example)
```

One Dokploy app at `call.denniskasper.dev` (Cloudflare **DNS-only**) + a `coturn`
host-network stack at `turn.denniskasper.dev`. The `TURN_SECRET` is shared between
the app and coturn via Dokploy env — never hardcoded. See
[`docs/adr/0003`](./docs/adr/0003-deploy-on-dokploy-dns-only.md).

## License

[MIT](./LICENSE) © Dennis Kasper.

The bundled MediaPipe Selfie Segmenter model
([`src/client/assets/selfie_segmenter.tflite`](./src/client/assets/selfie_segmenter.tflite))
is Google's, under Apache-2.0 — see
[`src/client/assets/README.md`](./src/client/assets/README.md).
