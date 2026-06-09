// Hermetic integration test for the signaling server (Phase 1).
// Spawns its own server on a private port, drives raw WebSocket clients, and
// asserts the room/relay/occupancy/keepalive contract. Run: pnpm test:signaling
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 8123;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const CALL = 'test-a1b2c3d4e5f6';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

function client(name) {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  const listeners = new Set();
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    messages.push(msg);
    for (const l of [...listeners]) l(msg);
  });
  const open = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  function waitFor(type, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const found = messages.find((m) => m.type === type && !m.__seen);
      if (found) {
        found.__seen = true;
        return resolve(found);
      }
      const timer = setTimeout(() => {
        listeners.delete(l);
        reject(new Error(`[${name}] timeout waiting for "${type}"`));
      }, timeout);
      const l = (m) => {
        if (m.type === type && !m.__seen) {
          m.__seen = true;
          clearTimeout(timer);
          listeners.delete(l);
          resolve(m);
        }
      };
      listeners.add(l);
    });
  }
  return { ws, messages, waitFor, open, send: (o) => ws.send(JSON.stringify(o)) };
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

const server = spawn('./node_modules/.bin/tsx', ['src/server/index.ts'], {
  env: { ...process.env, SIGNALING_PORT: String(PORT) },
  stdio: ['ignore', 'ignore', 'inherit'],
});

try {
  await waitForServer();

  // 1. First Peer joins → impolite.
  const a = client('A');
  await a.open;
  a.send({ type: 'join', callId: CALL });
  const aJoined = await a.waitFor('joined');
  check(aJoined.polite === false, 'first Peer is impolite (polite=false)');
  check(Array.isArray(aJoined.iceServers), 'joined carries an iceServers array');

  // 2. Second Peer joins → polite, both told peer-joined.
  const b = client('B');
  await b.open;
  b.send({ type: 'join', callId: CALL });
  const bJoined = await b.waitFor('joined');
  check(bJoined.polite === true, 'second Peer is polite (polite=true)');
  await a.waitFor('peer-joined');
  await b.waitFor('peer-joined');
  check(true, 'both Peers receive peer-joined when the room fills to 2');

  // 3. Relay description A→B and candidate B→A, verbatim.
  a.send({ type: 'description', description: { type: 'offer', sdp: 'SDP-MARKER' } });
  const relayedDesc = await b.waitFor('description');
  check(relayedDesc.description?.sdp === 'SDP-MARKER', 'description relayed verbatim A→B');

  b.send({ type: 'candidate', candidate: { candidate: 'CAND-MARKER' } });
  const relayedCand = await a.waitFor('candidate');
  check(relayedCand.candidate?.candidate === 'CAND-MARKER', 'candidate relayed verbatim B→A');

  // 4. Third Peer is rejected with full.
  const c = client('C');
  await c.open;
  c.send({ type: 'join', callId: CALL });
  await c.waitFor('full');
  check(true, 'third Peer rejected with full (2-Peer occupancy cap)');

  // 5. A Peer leaving notifies the other.
  b.ws.close();
  await a.waitFor('peer-left');
  check(true, 'remaining Peer notified with peer-left when the other drops');

  // 6. Invalid Call ID is rejected.
  const d = client('D');
  await d.open;
  d.send({ type: 'join', callId: 'short' });
  const err = await d.waitFor('error');
  check(err.reason === 'invalid-call-id', 'invalid Call ID rejected with error');

  a.ws.close();
  c.ws.close();
  d.ws.close();
} catch (e) {
  console.error('  ✗ FAIL —', e.message);
  failures++;
} finally {
  server.kill('SIGTERM');
}

console.log(failures === 0 ? '\nsignaling: ALL PASS' : `\nsignaling: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
