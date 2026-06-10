// Feature test for backlog #7: the open-tab ring. The Peer left Waiting must
// ring (chime hook) when the other Peer joins — including after a peer-left —
// while the Peer who joins an occupied room must stay silent.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:ring
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const rang = (page) => page.evaluate(() => window.__rang ?? -1);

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

  // ── Caller joins first and sits in Waiting ──
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  const link = await caller.evaluate(() => location.href);
  await caller.click('#joinCall');
  await caller.waitForSelector('#waiting:not(.is-hidden)', { timeout: 10000 });
  // Sit past the join grace period — a genuine wait, not a simultaneous join.
  await caller.waitForTimeout(1500);

  // ── Callee joins: the waiter rings, the joiner does not ──
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check((await rang(caller)) === 1, 'the Waiting Peer rings when the other Peer joins');
  check((await rang(callee)) === 0, 'the Peer joining an occupied room does not ring');

  // ── Peer leaves, then rejoins: the waiter rings again ──
  await callee.click('#hangup');
  await caller.waitForSelector('#waiting:not(.is-hidden)', { timeout: 10000 });
  check((await rang(caller)) === 1, 'peer-left itself does not ring');
  await caller.waitForTimeout(1500);
  // Hanging up cleared the hash, so goto(link) is a same-document navigation —
  // reload to get a fresh load, like opening the Call Link in a new tab.
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.reload({ waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check((await rang(caller)) === 2, 'a rejoin after peer-left rings the waiter again');
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nring: ALL PASS' : `\nring: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
