# Shared passphrase gate + signaling rate limits

The deployed app is publicly reachable. The unguessable Call ID already protects
individual Calls, but nothing protects the *deployment*: any visitor can create
calls, and — the real cost — every successful `join` mints time-limited TURN
credentials, letting strangers relay traffic through our coturn box (bandwidth we
pay for, on an IP we own, on a 2-CPU/4-GB server shared with other workloads).

**Decision:** gate the deployment with a single **shared Passphrase** (see
`CONTEXT.md`), enforced **server-side** — a `join` without the correct Passphrase
is rejected before any room state or TURN credentials exist — plus in-process
**rate limits** on the signaling endpoint (concurrent sockets per IP, message
rate per connection, frame size, Passphrase attempts per connection).

- The Passphrase is set via env (`APP_PASSPHRASE`); **unset = gate disabled**, so
  the change deploys safely with no behavior change until the env is set.
  > **Amendment (same day):** in **production** (`NODE_ENV=production`) the
  > server now refuses to start when `APP_PASSPHRASE`, `TURN_SECRET`, or
  > `TURN_URLS` is missing — a green deploy must mean a fully configured app
  > (the first real deploy went green while silently ungated). "Unset = open"
  > remains a dev/test affordance only.
  >
  > **Amendment 2 (2026-06-10):** an ungated production deploy is allowed as a
  > *deliberate* choice: `ALLOW_OPEN_ACCESS=1` boots without a passphrase. TURN
  > env stays strictly required. This keeps the guard's purpose — no
  > *accidental* open deploys — while not forcing the gate on operators.
- Comparison is constant-time over hashes; failures do not close the socket
  (retry-friendly) but are capped per connection.
- The client remembers the Passphrase in `localStorage` after one success, and
  **embeds it in minted Call Links** (`#<callId>&p=…`) so the invited Peer keeps
  the zero-friction "just open the link" flow. URL fragments are never sent to
  servers; the link was already the secret for the Call, so carrying the
  deployment secret in the same artifact does not widen the trust boundary
  (anyone you'd send the link to was being let in anyway).
- Rate limits read the client IP from `X-Forwarded-For` (set by Traefik; the app
  port is not directly reachable in production) with the socket address as
  fallback, and are deliberately generous — an abuse ceiling, not a quota, so two
  Peers behind the same CGNAT are unaffected.

## Alternatives considered

- **Leave it open.** Simplest; but relay abuse is a concrete, paid-for risk, and
  the box is shared. Rejected.
- **HTTP Basic Auth at Traefik.** Infra-only, but gates the *page* rather than
  the credential mint, breaks the clean link-opening flow with a browser auth
  prompt, and can't express "passphrase carried in the Call Link". Rejected.
- **Cloudflare Access.** Requires orange-proxying the record, putting Cloudflare
  inside the signaling TLS path — directly contradicts ADR-0003. Rejected.
- **Tailscale-only exposure.** Strongest gate, but kills "send a link to anyone
  with a browser", which is the product. Rejected.
- **Accounts / OAuth / magic links.** Per-identity revocation, but contradicts
  the "no account" ethos and adds persistent user state to a deliberately
  stateless server. Rejected.

## Consequences

- One shared secret: revoking access for one person means rotating the
  Passphrase (env change + redeploy) and re-sharing it. Acceptable at this scale.
- The Passphrase appears in Call Links and browser history on trusted devices —
  consistent with the existing threat model where the link itself is the secret.
- The signaling protocol gains an optional `passphrase` field on `join` and a
  `passphrase-required` error reason; old clients against a gated server simply
  see the rejection.
- Rate-limit state is in-memory per process (consistent with the no-DB design);
  it resets on restart, which is fine for an abuse ceiling.
- Brute-forcing the Passphrase over the WS is bounded by the attempt cap and the
  per-IP socket cap; choose a phrase with real entropy regardless.
