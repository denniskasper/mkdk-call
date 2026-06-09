# Deploy on Dokploy; call app served DNS-only; coturn outside Traefik

Hosted on the existing **`denniskasper.dev` int box** (Hetzner, 2 CPU / 4 GB,
Dokploy + Traefik + Cloudflare, already running the ai-factory stack).

**Frontend + Signaling = one Dokploy app.** A single Node container serves the
static frontend and the `ws` signaling endpoint, deployed from Git like the other
apps, at `call.denniskasper.dev`. Traefik terminates Let's Encrypt TLS.

**This record stays Cloudflare DNS-only (grey)** — unlike every other site here,
which is proxied (orange). Rationale: an orange record would have **Cloudflare
terminate the signaling TLS**, putting a third party in the signaling path (Call
IDs, timing, SDP with peer IPs + DTLS fingerprints). That contradicts the
project's "no provider in the chain" principle. Media is P2P and never touched
Cloudflare regardless.

**`coturn` = a separate host-networking stack** at `turn.denniskasper.dev` (also
grey), with UFW ports opened. It **cannot** sit behind Traefik, which is L7-HTTP
only — TURN needs raw UDP/TCP (3478 + a relay port range; 5349/TLS).

## Consequences

- Origin IP is exposed for these two subdomains (already known per the server
  README) and they lose Cloudflare's DDoS/WAF shield. Acceptable for a private
  two-person prototype; host is UFW/fail2ban hardened.
- MVP runs plain STUN+TURN on **3478**; **TURNS (5349/TLS)** is deferred until a
  restrictive firewall actually demands it (avoids cert management on coturn now).
- Shares a 2 CPU / 4 GB box with ai-factory; fine for 1:1 (signaling is tiny,
  relayed calls cost some bandwidth) but not for scale.
