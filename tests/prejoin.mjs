// Pre-join lobby test: live preview, mic/cam toggles before entering, and the
// key guarantee that a Peer sitting in Pre-join occupies NO room slot (the slot
// is taken only on Join). Requires a dev server on BASE_URL.
// Run: pnpm test:prejoin
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const preTrackEnabled = (page, kind) =>
  page.evaluate((k) => {
    const s = document.getElementById('previewVideo').srcObject;
    const t = k === 'audio' ? s.getAudioTracks() : s.getVideoTracks();
    return t[0]?.enabled ?? null;
  }, kind);

const shown = (page, sel) =>
  page.evaluate((s) => {
    const e = document.querySelector(s);
    return !!e && !e.classList.contains('is-hidden');
  }, sel);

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

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

try {
  const ctxOpts = { permissions: ['camera', 'microphone'] };
  const a = await (await browser.newContext(ctxOpts)).newPage();
  const c = await (await browser.newContext(ctxOpts)).newPage();
  const b = await (await browser.newContext(ctxOpts)).newPage();

  // A creates a call → Pre-join.
  await a.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await a.click('#createCall');
  await a.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  const link = await a.evaluate(() => location.href);

  check(await waitVideoLive(a, 'previewVideo'), 'pre-join shows a live camera preview');

  // Mic toggle in the lobby affects the preview track.
  await a.click('#preMic');
  check((await preTrackEnabled(a, 'audio')) === false, 'pre-join mic toggle disables the audio track');
  check((await a.getAttribute('#preMic', 'aria-pressed')) === 'true', 'pre-join mic button shows muted');
  await a.click('#preMic');
  check((await preTrackEnabled(a, 'audio')) === true, 'pre-join mic toggle re-enables the audio track');

  // Camera toggle in the lobby disables video + shows the "camera off" state.
  await a.click('#preCam');
  check((await preTrackEnabled(a, 'video')) === false, 'pre-join camera toggle disables the video track');
  check(await shown(a, '#previewOff'), 'pre-join shows a "camera is off" state');
  await a.click('#preCam');
  check((await preTrackEnabled(a, 'video')) === true, 'pre-join camera toggle re-enables the video track');

  // A joins (takes 1 slot).
  await a.click('#joinCall');
  await a.waitForSelector('#waiting:not(.is-hidden)', { timeout: 8000 });

  // C opens the link but STAYS in Pre-join (does not join) → takes no slot.
  await c.goto(link, { waitUntil: 'domcontentloaded' });
  await c.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  check(await shown(c, '#prejoin'), 'a third participant can sit in Pre-join without entering');

  // B opens the link and joins → connects with A, proving C took no slot.
  await b.goto(link, { waitUntil: 'domcontentloaded' });
  await b.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await b.click('#joinCall');
  await a.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await b.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'B joins and connects (Pre-join occupied no slot — the cap was free)');

  // Now A+B fill the room; if C finally joins it is correctly rejected.
  await c.click('#joinCall');
  await c.waitForSelector('#toast:not(.is-hidden)', { timeout: 8000 });
  const toastText = (await c.textContent('#toast')) ?? '';
  check(/two people|full/i.test(toastText), 'C is rejected only when it actually Joins a full room');
} catch (err) {
  console.log('  ✗ FAIL —', err.message);
  failures += 1;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nprejoin: ALL PASS' : `\nprejoin: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
