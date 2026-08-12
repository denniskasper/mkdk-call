# Changelog

Notable changes per version. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/). `package.json` is the source of
truth for the current version; releases are tagged `vX.Y.Z`.

## [Unreleased]

### Added

- **MIT license** (`LICENSE`, `license` field in `package.json`) — the repo is
  going public. The one third-party artifact, the bundled MediaPipe Selfie
  Segmenter, stays under Google's Apache-2.0 (compatible; provenance and hash
  recorded in `src/client/assets/README.md`).

### Changed

- **Docs-only commits no longer cause real rebuilds:** `.dockerignore` now
  excludes `**/*.md`, so a prose commit leaves the build context
  byte-identical and every Docker layer stays cached. The deploy runbook
  documents this alongside Dokploy's _Watch Paths_, which can stop such a
  push from triggering a build at all.
- **Deploy runbook** no longer names the internal Dokploy host, its Tailscale
  address, or the SSH user — placeholders instead. None of it was secret, but
  it mapped a private host for no reader benefit. The public IP stays: it
  already resolves from `call.denniskasper.dev`, which is Cloudflare DNS-only
  by design (ADR-0003).

## [0.4.0] — 2026-07-09

### Changed

- **Screen Share keeps the face** (backlog #11, ADR-0007): sharing no longer
  replaces the outgoing camera — the screen travels as a second video track
  on a fixed slot (voice / camera / screen), so the other Peer sees the
  shared screen _and_ the sharer's camera. The viewer shows the screen on
  the stage with the sharer's face as a second thumbnail (hidden for a
  sharer without a camera — audio-only Peers can share). Both Peers can
  share at once. While sharing, the camera self-caps to thumbnail quality
  and the screen gets `contentHint: 'detail'` (Saver caps it at ~1 Mbps),
  so shared text stays legible on tight links. No signaling or server
  change; a share now also survives being started while Waiting.

## [0.3.0] — 2026-07-08

### Added

- **Background Blur** (backlog #10, ADR-0006): an Off/On toggle in Pre-join
  and the in-call settings panel blurs everything except the person in the
  outgoing video. Person segmentation (MediaPipe selfie segmentation) and
  compositing run entirely on the sender's device — the raw camera never
  leaves it, and every byte (WASM runtime, model) is served by the deployment
  itself, never a third party. Lazy-loaded on first enable (~11 MB WASM +
  ~250 KB model; a Peer who never blurs downloads nothing), persisted per
  device, and **fail-closed**: if the pipeline dies mid-Call the camera turns
  off with a notice rather than exposing the room blur was hiding.

### Changed

- Static assets under `/assets/` (content-hashed by Vite, including the lazy
  blur runtime) are now served with `Cache-Control: immutable`; everything
  else is `no-cache` — same freshness stance as the cache-free service worker.

## [0.2.1] — 2026-06-10

### Fixed

- The Call Link now carries the Passphrase from the moment a call is created:
  copying the URL from the address bar in Pre-join (before Join appended
  `&p=`) used to produce a link that prompted the invited Peer for the
  Passphrase. The Passphrase is also percent-encoded strictly (`!'()*`
  included) so messenger linkification can't cut the tappable link short of it.

## [0.2.0] — 2026-06-10

### Added

- **Installable PWA** (backlog #8): web app manifest (standalone window,
  `mkdk·call` name, brand icon set including maskable and apple-touch icons)
  plus a minimal service worker that deliberately caches **nothing** —
  installability without stale clients. Icons are rendered from the brand SVG
  by `scripts/make-icons.mjs`.

### Changed

- Ring notifications now go through the service worker where one is available:
  they now work on Android Chrome (previously skipped silently), and tapping a
  notification refocuses the call window even from the worker.

## [0.1.0] — 2026-06-10

First versioned release: the MVP plus the post-MVP hardening and call-comfort
work (backlog items 1–7).

### Added

- **Calls (MVP):** 1:1 end-to-end-encrypted voice/video over WebRTC
  (DTLS-SRTP, perfect negotiation), peer-to-peer with a self-hosted Signaling
  Server and coturn Relay (ciphertext-only fallback). Call Link flow with
  browser-generated ~128-bit Call IDs; mute, camera toggle, screen share,
  hang-up; light/dark theme.
- **Access gate:** optional deployment Passphrase + signaling rate limits
  (ADR-0005); the server refuses to boot in production without required env
  (`ALLOW_OPEN_ACCESS=1` opts out deliberately).
- **Safety Numbers** (threat model B): in-call emoji+digit code derived from
  both DTLS fingerprints, compared verbally to expose a MITM signaling server.
- **Pre-join:** live preview with mic/camera toggles, persistent media-failure
  guidance, auto-recovery when a device appears or a permission flips,
  audio-only fallback.
- **Devices & quality:** mic/camera/speaker pickers (Pre-join + in-call,
  persisted), Auto/Saver/HD quality presets for the outgoing stream, and a
  connection stats panel (bitrate, data used, RTT, loss, direct-vs-relay) on
  the status pill.
- **Open-tab Ring** (backlog #7): a Peer in Waiting gets a chime, browser
  notification, and flashing tab title when the other Peer joins — entirely
  client-side, no push, no metadata.
- **Versioning:** semantic versioning from v0.1.0; the landing page shows the
  running version.

### Rejected (recorded decisions)

- Remote control / "Fernwartung" — browser security boundary; screen share +
  voice covers the support scenarios (see `docs/backlog.md`).
- Web Push cold-start ringing (backlog #9) — would break the stateless no-DB
  design and leak who/when metadata to third-party push infrastructure.

[0.4.0]: https://github.com/denniskasper/mkdk-call/releases/tag/v0.4.0
[0.3.0]: https://github.com/denniskasper/mkdk-call/releases/tag/v0.3.0
[0.2.1]: https://github.com/denniskasper/mkdk-call/releases/tag/v0.2.1
[0.2.0]: https://github.com/denniskasper/mkdk-call/releases/tag/v0.2.0
[0.1.0]: https://github.com/denniskasper/mkdk-call/releases/tag/v0.1.0
