// Hermetic test for the ADR-0005 access gate + rate limits. Spawns its own
// server with APP_PASSPHRASE set and a small per-IP connection cap, then
// asserts: rejection without/with-wrong passphrase (socket stays open for
// retry), acceptance with the right one, the attempt cap, the message-flood
// guard, and the per-IP connection cap. Run: pnpm test:gate
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 8124;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const PASS = 'test-secret-42';
const CALL = 'gate-a1b2c3d4e5f6';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

function client() {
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
  const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
  function waitFor(type, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const found = messages.find((m) => m.type === type && !m.__seen);
      if (found) {
        found.__seen = true;
        return resolve(found);
      }
      const timer = setTimeout(() => {
        listeners.delete(l);
        reject(new Error(`timeout waiting for "${type}"`));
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
  return { ws, waitFor, open, closed, send: (o) => ws.send(JSON.stringify(o)) };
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
  env: {
    ...process.env,
    SIGNALING_PORT: String(PORT),
    APP_PASSPHRASE: PASS,
    RATE_MAX_CONNS_PER_IP: '3',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});

try {
  await waitForServer();

  // 1. No passphrase → rejected, socket stays open, retry succeeds.
  const a = client();
  await a.open;
  a.send({ type: 'join', callId: CALL });
  const e1 = await a.waitFor('error');
  check(e1.reason === 'passphrase-required', 'join without Passphrase is rejected');
  a.send({ type: 'join', callId: CALL, passphrase: 'wrong-guess' });
  const e2 = await a.waitFor('error');
  check(e2.reason === 'passphrase-required', 'join with wrong Passphrase is rejected');
  a.send({ type: 'join', callId: CALL, passphrase: PASS });
  const joined = await a.waitFor('joined');
  check(joined.polite === false, 'same socket joins once the right Passphrase is given');
  check(Array.isArray(joined.iceServers), 'TURN credentials are only minted after the gate');

  // 2. Attempt cap: repeated wrong guesses close the socket.
  const b = client();
  await b.open;
  for (let i = 0; i < 5; i++) b.send({ type: 'join', callId: CALL, passphrase: `nope-${i}` });
  const bCode = await b.closed;
  check(bCode === 1008, 'socket closed after too many Passphrase attempts (1008)');

  // 3. Message flood → terminated by the token bucket.
  const f = client();
  await f.open;
  for (let i = 0; i < 80; i++) f.send({ type: 'bye' });
  await Promise.race([
    f.closed,
    new Promise((_, rej) => setTimeout(() => rej(new Error('flood not terminated')), 4000)),
  ]);
  check(true, 'message flood terminates the connection (token bucket)');

  // 4. Per-IP connection cap (3): with `a` still open, two more fit, a fourth is refused.
  const c1 = client();
  await c1.open;
  const c2 = client();
  await c2.open;
  const c3 = client();
  const code = await Promise.race([
    c3.closed,
    new Promise((_, rej) => setTimeout(() => rej(new Error('4th connection not refused')), 3000)),
  ]);
  check(code === 1008, 'per-IP connection cap refuses the 4th socket (1008)');

  a.ws.close();
  c1.ws.close();
  c2.ws.close();

  // 5. Production boot guard: missing required env → the server refuses to start.
  const prodEnv = { ...process.env, NODE_ENV: 'production', SIGNALING_PORT: '8125' };
  delete prodEnv.TURN_SECRET;
  delete prodEnv.TURN_URLS;
  delete prodEnv.APP_PASSPHRASE;
  const boot = spawn('./node_modules/.bin/tsx', ['src/server/index.ts'], {
    env: prodEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let bootErr = '';
  boot.stderr.on('data', (d) => (bootErr += d.toString()));
  const bootCode = await Promise.race([
    new Promise((resolve) => boot.on('exit', (code) => resolve(code))),
    new Promise((_, rej) => setTimeout(() => rej(new Error('prod boot guard did not exit')), 8000)),
  ]);
  check(bootCode === 1, 'production refuses to start without required env (exit 1)');
  check(/missing required env/.test(bootErr), 'boot failure names the missing variables');

  // 6. Deliberate open access: ALLOW_OPEN_ACCESS=1 boots production without a passphrase.
  const openEnv = {
    ...process.env,
    NODE_ENV: 'production',
    SIGNALING_PORT: '8126',
    TURN_SECRET: 'x',
    TURN_URLS: 'turn:example.invalid:3478',
    ALLOW_OPEN_ACCESS: '1',
  };
  delete openEnv.APP_PASSPHRASE;
  const open = spawn('./node_modules/.bin/tsx', ['src/server/index.ts'], {
    env: openEnv,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let openOk = false;
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch('http://127.0.0.1:8126/healthz');
      if (res.ok) {
        openOk = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  check(openOk, 'ALLOW_OPEN_ACCESS=1 deliberately boots production without a passphrase');
  open.kill('SIGTERM');
} catch (e) {
  console.error('  ✗ FAIL —', e.message);
  failures++;
} finally {
  server.kill('SIGTERM');
}

console.log(failures === 0 ? '\ngate: ALL PASS' : `\ngate: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
