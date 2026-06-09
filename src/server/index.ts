import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { Rooms, type Peer } from './rooms';
import { createTurnIceServers } from './turn';
import { CALL_ID_RE, RELAY_TYPES, type ServerMessage } from '../shared/messages';

const PORT = Number(process.env.SIGNALING_PORT ?? process.env.PORT ?? 8080);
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
    if (err || !stat.isFile()) {
      // SPA fallback: unknown paths serve index.html (call links are client-routed).
      filePath = path.join(STATIC_DIR, 'index.html');
    }
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404).end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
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

// ── Signaling ──────────────────────────────────────────────────────────────
const rooms = new Rooms();
const wss = new WebSocketServer({ server, path: '/ws' });

interface Connection {
  callId?: string;
  peer?: Peer;
  isAlive: boolean;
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

wss.on('connection', (ws) => {
  const conn: Connection = { isAlive: true };
  connections.set(ws, conn);
  ws.on('pong', () => {
    conn.isAlive = true;
  });

  ws.on('message', (raw) => {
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
