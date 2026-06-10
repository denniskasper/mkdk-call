// Regression test (v0.2.1): the Call Link must carry the Passphrase from the
// moment a call is created — not only after Join — and the encoding must
// survive messenger linkification (no raw !'()* in the URL). The invited Peer
// must pick the Passphrase up from the link without typing anything.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:link
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const PASS = "geheim! (sehr)'*und mehr";

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

try {
  const ctxOpts = { permissions: ['camera', 'microphone'] };
  const caller = await (await browser.newContext(ctxOpts)).newPage();
  const callee = await (await browser.newContext(ctxOpts)).newPage();

  // ── A device that knows the Passphrase mints a complete link in Pre-join ──
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.evaluate((p) => localStorage.setItem('mkdk-pass', p), PASS);
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  const hash = await caller.evaluate(() => location.hash);
  check(/^#k-[0-9a-f]{32}&p=/.test(hash), 'Pre-join URL already carries &p= (address-bar copy works)');
  const encoded = hash.split('&p=')[1] ?? '';
  check(!/[!'()*]/.test(encoded), 'no linkifier-hostile characters survive encoding');
  check(decodeURIComponent(encoded) === PASS, 'encoding round-trips to the exact Passphrase');

  // ── The Waiting overlay's Copy field carries the same complete link ──
  await caller.click('#joinCall');
  await caller.waitForSelector('#waiting:not(.is-hidden)', { timeout: 10000 });
  const copied = await caller.inputValue('#callLink');
  check(copied.includes(`&p=${encoded}`), 'Copy-button link includes the encoded Passphrase');

  // ── The invited Peer joins via the link alone, no typing ──
  await callee.goto(copied, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  const passRowHidden = await callee.evaluate(() =>
    document.getElementById('passRow').classList.contains('is-hidden'),
  );
  check(passRowHidden, 'invited Peer is not asked to type a Passphrase');
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'call connects via the link alone');
  check(
    (await callee.evaluate(() => localStorage.getItem('mkdk-pass'))) === PASS,
    'invited Peer parsed and persisted the Passphrase from the link',
  );
  check(
    await callee.evaluate((enc) => location.hash.includes(`&p=${enc}`), encoded),
    "invited Peer's URL keeps the complete link (re-shareable)",
  );
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nlink: ALL PASS' : `\nlink: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
