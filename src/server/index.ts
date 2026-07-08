import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { Rooms, type Peer } from './rooms';
import { createTurnIceServers } from './turn';
import { CALL_ID_RE, RELAY_TYPES, type ServerMessage } from '../shared/messages';

const PORT = Number(process.env.SIGNALING_PORT ?? process.env.PORT ?? 8080);

// Fail fast in production: a green deploy must mean a fully configured app.
// Missing TURN env silently breaks the relay path; a missing passphrase
// silently leaves the deployment open (ADR-0005 amendment). An ungated deploy
// must be a deliberate choice: set ALLOW_OPEN_ACCESS=1 to boot without a
// passphrase. Dev and tests run without NODE_ENV=production, unaffected.
if (process.env.NODE_ENV === 'production') {
  const required = ['TURN_SECRET', 'TURN_URLS'];
  if (process.env.ALLOW_OPEN_ACCESS !== '1') required.push('APP_PASSPHRASE');
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(
      `[mkdk-call] refusing to start: missing required env in production: ${missing.join(', ')}` +
        ' (set ALLOW_OPEN_ACCESS=1 to deliberately run without a passphrase)',
    );
    process.exit(1);
  }
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// In production the built client lives next to the bundled server (dist/client).
// In dev this directory may not exist — Vite serves the client instead.
const STATIC_DIR = path.resolve(__dirname, '../client');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): void {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let filePath = path.join(STATIC_DIR, urlPath === '/' ? 'index.html' : urlPath);

  // Reject path traversal outside the static root.
  if (!filePath.startsWith(STATIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    let fallback = false;
    if (err || !stat.isFile()) {
      // SPA fallback: unknown paths serve index.html (call links are client-routed).
      filePath = path.join(STATIC_DIR, 'index.html');
      fallback = true;
    }
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404).end('Not found');
        return;
      }
      // Vite content-hashes everything under /assets/ (incl. the lazy blur
      // WASM + model, ADR-0006) — cache those forever, nothing else (a stale
      // client is worse than a slow one, see public/sw.js).
      const immutable = !fallback && urlPath.startsWith('/assets/');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(data);
    });
  });
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    return;
  }
  serveStatic(req, res);
});

// ── Access gate + rate limits (ADR-0005) ────────────────────────────────────
// Passphrase: optional shared secret gating the deployment. Unset = disabled.
const PASSPHRASE = process.env.APP_PASSPHRASE ?? '';
// Limits are an abuse ceiling, not a quota — generous enough for Peers behind
// the same NAT. In-memory only, consistent with the no-DB design.
const MAX_CONNS_PER_IP = Number(process.env.RATE_MAX_CONNS_PER_IP ?? 16);
const MSG_BUCKET_CAPACITY = 50; // burst (call setup is bursty, then quiet)
const MSG_REFILL_PER_SEC = 10;
const MAX_PASS_FAILURES = 5;
const MAX_FRAME_BYTES = 64 * 1024; // an SDP is a few KB

/** Constant-time passphrase check (hash both sides to equalise length). */
function passphraseOk(given: unknown): boolean {
  if (!PASSPHRASE) return true;
  if (typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(PASSPHRASE).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Client IP: Traefik's X-Forwarded-For in production (the app port is not
 * directly reachable there), socket address in dev. */
function clientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

const ipConns = new Map<string, number>();

// ── Signaling ──────────────────────────────────────────────────────────────
const rooms = new Rooms();
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_FRAME_BYTES });

interface Connection {
  callId?: string;
  peer?: Peer;
  isAlive: boolean;
  ip: string;
  tokens: number;
  lastRefill: number;
  passFailures: number;
}

const connections = new Map<WebSocket, Connection>();

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function parseMessage(raw: RawData): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw.toString());
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as Record<string, unknown>).type === 'string'
    ) {
      return value as Record<string, unknown>;
    }
  } catch {
    /* ignore malformed frames */
  }
  return null;
}

function handleLeave(ws: WebSocket): void {
  const conn = connections.get(ws);
  if (!conn?.peer || !conn.callId) return;
  const remaining = rooms.leave(conn.callId, conn.peer);
  conn.peer = undefined;
  conn.callId = undefined;
  if (remaining) {
    send(remaining.ws, { type: 'peer-left' });
  }
}

wss.on('connection', (ws, req) => {
  const ip = clientIp(req);
  const active = ipConns.get(ip) ?? 0;
  if (active >= MAX_CONNS_PER_IP) {
    ws.close(1008, 'too-many-connections');
    return;
  }
  ipConns.set(ip, active + 1);

  const conn: Connection = {
    isAlive: true,
    ip,
    tokens: MSG_BUCKET_CAPACITY,
    lastRefill: Date.now(),
    passFailures: 0,
  };
  connections.set(ws, conn);
  ws.on('pong', () => {
    conn.isAlive = true;
  });

  ws.on('message', (raw) => {
    // Token bucket: refill by elapsed time, spend one per message.
    const now = Date.now();
    conn.tokens = Math.min(
      MSG_BUCKET_CAPACITY,
      conn.tokens + ((now - conn.lastRefill) / 1000) * MSG_REFILL_PER_SEC,
    );
    conn.lastRefill = now;
    if (conn.tokens < 1) {
      ws.terminate();
      return;
    }
    conn.tokens -= 1;

    const msg = parseMessage(raw);
    if (!msg) return;

    // ── join ──
    if (msg.type === 'join') {
      if (conn.peer) return; // already in a room on this socket
      const callId = msg.callId;
      if (typeof callId !== 'string' || !CALL_ID_RE.test(callId)) {
        send(ws, { type: 'error', reason: 'invalid-call-id' });
        ws.close();
        return;
      }
      // Passphrase gate (ADR-0005): reject before any room state or TURN
      // credentials exist. Socket stays open so the client can retry.
      if (!passphraseOk(msg.passphrase)) {
        conn.passFailures += 1;
        send(ws, { type: 'error', reason: 'passphrase-required' });
        if (conn.passFailures >= MAX_PASS_FAILURES) {
          ws.close(1008, 'too-many-attempts');
        }
        return;
      }
      const result = rooms.join(callId, ws);
      if (!result.ok) {
        send(ws, { type: 'full' });
        ws.close();
        return;
      }
      conn.callId = callId;
      conn.peer = result.peer;
      send(ws, {
        type: 'joined',
        polite: result.peer.polite,
        iceServers: createTurnIceServers(),
      });
      // When the second Peer arrives, both sides start negotiation.
      const other = rooms.other(callId, result.peer);
      if (other) {
        send(ws, { type: 'peer-joined' });
        send(other.ws, { type: 'peer-joined' });
      }
      return;
    }

    // ── bye ──
    if (msg.type === 'bye') {
      handleLeave(ws);
      return;
    }

    // ── relay (description / candidate) verbatim to the other Peer ──
    if (RELAY_TYPES.has(msg.type as string) && conn.peer && conn.callId) {
      const other = rooms.other(conn.callId, conn.peer);
      if (other) {
        send(other.ws, msg as unknown as ServerMessage);
      }
    }
  });

  ws.on('close', () => {
    handleLeave(ws);
    connections.delete(ws);
    const left = (ipConns.get(conn.ip) ?? 1) - 1;
    if (left <= 0) ipConns.delete(conn.ip);
    else ipConns.set(conn.ip, left);
  });
  ws.on('error', () => {
    /* surfaced via close */
  });
});

// Keepalive: ping every 25s, drop sockets that miss a pong (survives proxy
// idle timeouts so a call can run through ICE restarts and screen-share
// renegotiation).
const KEEPALIVE_MS = 25_000;
const keepalive = setInterval(() => {
  for (const [ws, conn] of connections) {
    if (!conn.isAlive) {
      ws.terminate();
      continue;
    }
    conn.isAlive = false;
    ws.ping();
  }
}, KEEPALIVE_MS);

wss.on('close', () => clearInterval(keepalive));

server.listen(PORT, () => {
  console.info(`[mkdk-call] signaling + static server listening on http://localhost:${PORT}`);
});
