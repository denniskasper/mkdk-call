# mkdk-call

A self-hosted, **end-to-end-encrypted 1:1** voice / video / screen-share call app.
Media flows peer-to-peer over WebRTC (DTLS-SRTP) — **no provider is ever in the
media path**. The only server roles are a thin signaling service and a TURN relay
(which sees ciphertext only), both self-hosted.

- **Glossary:** [`CONTEXT.md`](./CONTEXT.md)
- **Architecture decisions:** [`docs/adr/`](./docs/adr/)
- **Build plan:** [`docs/plans/2026-06-09-mvp-implementation.md`](./docs/plans/2026-06-09-mvp-implementation.md)

## Status

Design locked; implementation not yet started. See the build plan.

## Quick start (planned)

```bash
npm install
npm run dev        # Vite client (:5173) + ws signaling server (:8080)
```

Open `http://localhost:5173`, create a call, and open the link in a second tab for
a full local loopback test — no TLS, STUN, or TURN required (see the build plan's
local-testing section).

## Deploy

One Dokploy app at `call.denniskasper.dev` (Cloudflare **DNS-only**) + a `coturn`
host-network stack at `turn.denniskasper.dev`. See [`docs/adr/0003`](./docs/adr/0003-deploy-on-dokploy-dns-only.md).
