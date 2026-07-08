# Self-hosted ML segmentation for Background Blur

Background Blur (see `CONTEXT.md`) needs real-time person segmentation in the
browser. The best available option is Google's MediaPipe selfie-segmentation
stack: a WASM runtime published on npm (`@mediapipe/tasks-vision`, ~11 MB
binary from the lockfile-pinned package) plus a ~250 KB `.tflite` model that
Google hosts on `storage.googleapis.com` and does **not** ship in the npm
package.

**Decision:** add `@mediapipe/tasks-vision` (version-pinned) as the project's
**first client runtime dependency**, and **commit the model file to the repo**
(`src/client/assets/`, emitted as a content-hashed Vite asset), recording its
source URL and SHA-256 alongside it (`src/client/assets/README.md`). At call
time every byte — JS, WASM, model — is served by the operator's own VPS.

- Loading the model or WASM from Google's CDN at runtime was rejected outright:
  it would make a Call contact a third party, contradicting the founding
  "no third-party provider" stance (ADR-0001 spirit) and leaking usage timing.
- Fetching the model at build time (pinned URL + checksum, gitignored) keeps
  git slim but puts an external URL in the deploy path — a fresh build fails
  the day Google moves the file. Rejected: reproducible offline builds are
  worth a one-time ~250 KB addition to git history.
- Vendoring the JS/WASM by hand (keeping zero npm deps) was rejected: the
  lockfile already pins bytes, and hand-vendoring makes security updates
  manual diff-archaeology.
- Everything runs on-device; segmentation output never leaves the browser, so
  the E2E privacy model is unchanged.

## Consequences

- The zero-client-runtime-deps property is gone; the bar for the _second_
  dependency should stay this high.
- ~250 KB of binary lives in git history permanently; model upgrades replace
  the file (new hash, new filename) rather than mutate it.
- The Peer who never enables Background Blur downloads none of this — the
  runtime (~11 MB WASM, ~3.3 MB over the wire) and model are lazy-loaded on
  first enable. The service worker deliberately caches nothing, so the server
  now sends `Cache-Control: immutable` for the content-hashed `/assets/` —
  the download happens once per version, not once per Call.
