# Browser-first client; defer native app and Tor

The MVP is a **static browser web app**, not a native desktop app — even though
stronger *metadata* privacy via Tor (onion-service signaling, and optionally
media-over-Tor) would eventually favor a **native** client that can bundle a Tor
client and prevent WebRTC IP leaks.

Rationale: the browser gives the fastest path to a working private call — zero
install, cross-platform including mobile — and the WebRTC logic ports cleanly into
a native shell (Tauri/Electron) later.

## Consequences

- A serious Tor mode is a future **re-shell**, not an in-browser feature (a normal
  browser can't reach `.onion`, and Tor Browser breaks WebRTC).
- Threat model starts at **level A** (trust the self-hosted server). Level B
  (out-of-band safety-number verification) and level C (Tor metadata hiding) are
  deferred but the architecture leaves room for both.
