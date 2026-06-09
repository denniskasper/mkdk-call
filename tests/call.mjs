// End-to-end two-peer call test, written against the Playwright *programmatic*
// API (the test runner hangs in this sandbox, the programmatic browser works).
// Drives two isolated browser contexts with synthetic media through the real
// landing → Pre-join → Join → call flow and asserts a live two-way connection.
//
// Requires a dev server on BASE_URL (default http://localhost:5173).
// Run: pnpm test:e2e
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

/** Click through the Pre-join lobby into the call. */
async function joinFromPrejoin(page) {
  await page.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await page.click('#joinCall');
}

async function waitVideoLive(page, id, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await page.evaluate((vid) => {
      const v = document.getElementById(vid);
      return !!v && v.videoWidth > 0;
    }, id);
    if (ok) return true;
    await page.waitForTimeout(200);
  }
  return false;
}

async function waitRemoteLive(page, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(() => {
      const v = document.getElementById('remoteVideo');
      return !!v && v.videoWidth > 0 && v.readyState >= 2;
    });
    if (ok) return true;
    await page.waitForTimeout(300);
  }
  return false;
}

function remoteTracks(page) {
  return page.evaluate(() => {
    const v = document.getElementById('remoteVideo');
    const s = v?.srcObject ?? null;
    return { audio: s ? s.getAudioTracks().length : 0, video: s ? s.getVideoTracks().length : 0 };
  });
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
  const ctxA = await browser.newContext(ctxOpts);
  const ctxB = await browser.newContext(ctxOpts);
  const caller = await ctxA.newPage();
  const callee = await ctxB.newPage();

  // Caller creates a call → lands in Pre-join with a minted link.
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await caller.waitForFunction(() => location.hash.length > 4, null, { timeout: 10000 });
  const link = await caller.evaluate(() => location.href);
  check(link.includes('#k-'), 'caller minted a Call Link');

  // Pre-join shows a live self-preview before joining.
  check(await waitVideoLive(caller, 'previewVideo'), 'pre-join shows a live camera preview');

  // Caller joins → waiting overlay.
  await caller.click('#joinCall');
  await caller.waitForSelector('#waiting:not(.is-hidden)', { timeout: 8000 });
  check(true, 'caller shows the waiting overlay after joining');

  // Callee opens the same link and joins from its own Pre-join.
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await joinFromPrejoin(callee);

  // Both peers reach a connected state.
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'both peers reached connectionState=connected');

  // Waiting overlay clears for the caller.
  await caller.waitForSelector('#waiting', { state: 'hidden', timeout: 5000 });
  check(true, 'waiting overlay clears once the peer joins');

  // Remote media actually rendering both ways.
  check(await waitRemoteLive(caller), 'caller remote video is rendering frames');
  check(await waitRemoteLive(callee), 'callee remote video is rendering frames');

  const tA = await remoteTracks(caller);
  const tB = await remoteTracks(callee);
  check(tA.audio === 1 && tA.video === 1, 'caller receives 1 remote audio + 1 video track');
  check(tB.audio === 1 && tB.video === 1, 'callee receives 1 remote audio + 1 video track');

  // Third peer is rejected (2-Peer cap) on Join and bounced to the landing.
  const ctxC = await browser.newContext(ctxOpts);
  const third = await ctxC.newPage();
  await third.goto(link, { waitUntil: 'domcontentloaded' });
  await joinFromPrejoin(third);
  await third.waitForSelector('#toast:not(.is-hidden)', { timeout: 8000 });
  const toastText = (await third.textContent('#toast')) ?? '';
  check(/two people|full/i.test(toastText), 'third peer is rejected with a "call full" message');
  await third.waitForSelector('#landing:not(.is-hidden)', { timeout: 5000 });
  check(true, 'third peer is returned to the landing screen');
  await ctxC.close();
} catch (err) {
  console.log('  ✗ FAIL —', err.message);
  failures += 1;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\ncall e2e: ALL PASS' : `\ncall e2e: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
