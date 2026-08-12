# Deploy runbook — mkdk·call on Dokploy

Step-by-step to stand up a fresh production deployment. Architecture rationale is
in [`docs/adr/0003`](../adr/0003-deploy-on-dokploy-dns-only.md); this is the *how*.

**Shape:** one Dokploy app at `call.denniskasper.dev` (Cloudflare **grey / DNS-only**)
serving the client + `/ws`, and a standalone host-networking **coturn** stack at
`turn.denniskasper.dev`. A single `TURN_SECRET` is shared between the app (which
mints time-limited TURN credentials) and coturn. **Never commit the secret.**

## Prerequisites

- A Dokploy box (here: a Hetzner VPS, public IP `116.203.245.195`), reachable
  over **Tailscale** — the Dokploy panel is bound to the tailnet only, so it is
  the Tailscale hostname (`<dokploy-host>` below), not the public IP, that the
  admin steps go through.
- The domain's Cloudflare zone (here: **`denniskasper.dev`** — its *own* zone).
- Dokploy's GitHub integration has access to the repo `denniskasper/mkdk-call`.
- SSH to the box: `ssh <user>@<dokploy-host>`.

---

## 1. DNS (Cloudflare)

In the **`denniskasper.dev`** zone (⚠️ *not* `denniskasper.com` — a different zone),
add two **A** records, both **DNS only (grey cloud)**:

| Name | Content |
|---|---|
| `call` | `116.203.245.195` |
| `turn` | `116.203.245.195` |

> Grey, not orange: an orange/proxied record makes Cloudflare terminate the
> signaling TLS, putting a third party in the signaling path (ADR-0003). Grey
> exposes the origin IP — accepted for this private prototype.

Verify: `dig +short call.denniskasper.dev` → `116.203.245.195`.

---

## 2. coturn on the box (via SSH)

```bash
ssh <user>@<dokploy-host> 'mkdir -p ~/mkdk-turn'

# config (from the repo) + compose
scp deploy/turnserver.conf <user>@<dokploy-host>:~/mkdk-turn/turnserver.conf   # or pipe via: ssh ... 'cat > ~/mkdk-turn/turnserver.conf' < deploy/turnserver.conf
```

`~/mkdk-turn/docker-compose.yml`:
```yaml
services:
  coturn:
    image: coturn/coturn:4.6
    network_mode: host            # raw UDP/TCP — cannot sit behind Traefik
    restart: unless-stopped
    volumes:
      - ./turnserver.conf:/etc/coturn/turnserver.conf:ro
    command: -c /etc/coturn/turnserver.conf --static-auth-secret=${TURN_SECRET:?set TURN_SECRET in .env} --external-ip=116.203.245.195
```

UFW (host networking, so the host firewall governs it):
```bash
ssh <user>@<dokploy-host> 'sudo ufw allow 3478/udp; sudo ufw allow 3478/tcp; sudo ufw allow 49160:49200/udp'
```
The relay range must match `min-port`/`max-port` in `turnserver.conf`.

---

## 3. TURN_SECRET (shared, never in chat/git)

Generate it **straight into the box `.env`**, then read it back for Dokploy:
```bash
ssh <user>@<dokploy-host> 'umask 077; openssl rand -hex 32 | sed "s/^/TURN_SECRET=/" > ~/mkdk-turn/.env'
ssh <user>@<dokploy-host> 'cat ~/mkdk-turn/.env'   # copy this value for step 4
```

Bring coturn up:
```bash
ssh <user>@<dokploy-host> 'cd ~/mkdk-turn && docker compose up -d'
```

---

## 4. Dokploy app

New **Application** → **GitHub** → repo `denniskasper/mkdk-call`, branch `main`:

- **Build Type:** Dockerfile
- **Docker File:** `deploy/Dockerfile`
- **Docker Context Path:** `.` ← **required.** Left blank, Dokploy uses the
  Dockerfile's folder (`deploy/`) as the build context and the build fails with
  `"/pnpm-workspace.yaml": not found`.
- **Build Path:** `/`
- **Port:** `8080`
- **Domain:** `call.denniskasper.dev`, HTTPS (Let's Encrypt), HTTP→HTTPS redirect
- **Environment:**
  ```
  TURN_SECRET=<the exact value from ~/mkdk-turn/.env>
  TURN_URLS=turn:turn.denniskasper.dev:3478?transport=udp
  STUN_URLS=stun:turn.denniskasper.dev:3478
  SIGNALING_PORT=8080
  # access gate (ADR-0005) — REQUIRED in production:
  APP_PASSPHRASE=<a high-entropy shared phrase>
  ```

  > The server **refuses to start** in production if `TURN_SECRET`, `TURN_URLS`,
  > or `APP_PASSPHRASE` is missing — the deploy goes red instead of silently
  > shipping an unrelayed/ungated app (ADR-0005 amendment). To run **without**
  > the passphrase gate on purpose, set `ALLOW_OPEN_ACCESS=1` instead of
  > `APP_PASSPHRASE`.

Deploy. WebSockets (`/ws`) pass through Traefik with no extra config. With
**Trigger Type = On Push**, future pushes to `main` auto-redeploy.

### Docs-only pushes should not redeploy

Prose commits (README, `CHANGELOG.md`, `CONTEXT.md`, `docs/`) change nothing the
app runs. Two layers keep them cheap, and it is worth understanding which does
what:

- **`.dockerignore` excludes `**/*.md`** — so a docs-only commit produces a
  byte-identical build context. Even if a build *is* triggered, every layer
  hits the cache and no `pnpm install` or `pnpm build` re-runs. This is the
  safety net, and it works with no Dokploy configuration at all.
- **Dokploy → app → *Watch Paths*** — set it to the paths that actually affect
  the artifact (e.g. `src/**`, `public/**`, `index.html`, `package.json`,
  `pnpm-lock.yaml`, `deploy/**`, `vite.config.ts`) so a docs push never even
  starts a build. Optional; without it you get a fast no-op rebuild instead.

Leaving both unset is harmless — you just pay a full rebuild for a typo fix.

---

## 5. Verify

```bash
curl -sI https://call.denniskasper.dev/ | head -1          # HTTP/2 200
curl -s  https://call.denniskasper.dev/healthz             # ok
# WebSocket through Traefik:
node -e "import('ws').then(({default:W})=>{const w=new W('wss://call.denniskasper.dev/ws');w.on('open',()=>{console.log('wss ok');process.exit(0)});w.on('error',()=>process.exit(1))})"
```

STUN reachability of coturn (public, no auth) and the full force-relay path are
covered by `tests/relay.mjs` logic; against production, point a force-relay run at
`https://call.denniskasper.dev/?relay=1` (two peers) and confirm the selected ICE
candidate is `relay` on `116.203.245.195` in the `49160–49200` range.

Final human test: laptop (Wi-Fi) **Create a call** → open the link on a phone over
**cellular** → live two-way call across real networks.

---

## Gotchas (things we actually hit)

- **DNS zone:** records must live in the `denniskasper.dev` zone, named `call`/`turn`
  — not under the `.com` zone (which yields `call.denniskasper.dev.denniskasper.com`).
- **Docker Context Path = `.`** in Dokploy (see step 4).
- **Grey not orange** Cloudflare records.
- **Secret must match** between `~/mkdk-turn/.env` and the Dokploy app env, or TURN
  allocation fails and relayed calls won't connect.
- **Tailscale SSH check:** the first SSH may require a one-time browser approval.
