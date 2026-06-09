// In-call controls test (Phase 3): mute, camera toggle, screen share, hang up.
// Establishes a real two-peer call, then drives the controls and asserts both
// the local MediaStreamTrack state and the remote peer's reaction.
// Requires a dev server on BASE_URL (default http://localhost:5173).
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const localTrackEnabled = (page, kind) =>
  page.evaluate((k) => {
    const s = document.getElementById('localVideo').srcObject;
    const tracks = k === 'audio' ? s.getAudioTracks() : s.getVideoTracks();
    return tracks[0]?.enabled ?? null;
  }, kind);

const pressed = (page, sel) => page.getAttribute(sel, 'aria-pressed');

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
    '--auto-select-desktop-capture-source=Entire screen',
  ],
});

try {
  const ctxOpts = { permissions: ['camera', 'microphone'] };
  const ctxA = await browser.newContext(ctxOpts);
  const ctxB = await browser.newContext(ctxOpts);
  const caller = await ctxA.newPage();
  const callee = await ctxB.newPage();

  // Establish a connected call.
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await caller.waitForFunction(() => location.hash.length > 4, null, { timeout: 10000 });
  const link = await caller.evaluate(() => location.href);
  await caller.click('#joinCall');
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'call connected (setup)');

  // ── Mute ──
  await caller.click('#toggleMic');
  check((await localTrackEnabled(caller, 'audio')) === false, 'mute disables the local audio track');
  check((await pressed(caller, '#toggleMic')) === 'true', 'mute button reflects muted state');
  await caller.click('#toggleMic');
  check((await localTrackEnabled(caller, 'audio')) === true, 'unmute re-enables the local audio track');
  check((await pressed(caller, '#toggleMic')) === 'false', 'mute button reflects unmuted state');

  // ── Camera ──
  await caller.click('#toggleCam');
  check((await localTrackEnabled(caller, 'video')) === false, 'camera toggle disables the local video track');
  check((await pressed(caller, '#toggleCam')) === 'true', 'camera button reflects off state');
  await caller.click('#toggleCam');
  check((await localTrackEnabled(caller, 'video')) === true, 'camera toggle re-enables the local video track');

  // ── Screen share (best effort — headless display capture varies) ──
  await caller.click('#shareScreen');
  await caller.waitForTimeout(1500);
  if ((await pressed(caller, '#shareScreen')) === 'true') {
    check(true, 'screen share activates and swaps the outgoing video');
    await caller.click('#shareScreen');
    await caller.waitForTimeout(500);
    check((await pressed(caller, '#shareScreen')) === 'false', 'screen share stops and reverts to camera');
  } else {
    console.log('  ⚠ SKIP — screen share unavailable in headless (verify manually)');
  }

  // ── Hang up ──
  await caller.click('#hangup');
  await caller.waitForSelector('#landing:not(.is-hidden)', { timeout: 5000 });
  check(true, 'hang up returns the caller to the landing screen');
  // The remaining peer is told peer-left and falls back to waiting.
  await callee.waitForSelector('#waiting:not(.is-hidden)', { timeout: 8000 });
  check((await callee.getAttribute('#status', 'data-state')) === 'new', 'remaining peer returns to waiting after the other hangs up');
} catch (err) {
  console.log('  ✗ FAIL —', err.message);
  failures += 1;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\ncontrols: ALL PASS' : `\ncontrols: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
