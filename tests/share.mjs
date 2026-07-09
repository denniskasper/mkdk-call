// Screen Share test (backlog #11, ADR-0007): the screen travels on a fixed
// second video slot while the camera keeps flowing — the other Peer sees
// screen AND face. Covers: slot creation + bidirectional reuse, the share-time
// bitrate split, stop/restart via track mute, the audio-only sharer (trackless
// camera slot), and the Background Blur interplay.
//
// getDisplayMedia is stubbed with a painted-canvas stream: deterministic in
// headless (real display capture varies — controls.mjs keeps the best-effort
// real-capture smoke test), and our track handling is source-agnostic.
// Requires a dev server on BASE_URL (default http://localhost:5173).
// Run: pnpm test:share
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

async function waitFor(page, fn, label, timeout = 15000) {
  try {
    await page.waitForFunction(fn, null, { timeout });
    check(true, label);
    return true;
  } catch {
    check(false, label);
    return false;
  }
}

// The in-call chrome auto-hides after 3.5s idle — wake it before clicking.
async function wake(page) {
  await page.mouse.move(200, 200);
  await page.mouse.move(240, 240);
  await page.waitForSelector('#stage:not(.idle)', { timeout: 5000 });
}

const stubDisplayMedia = () => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    let hue = 0;
    const paint = () => {
      hue = (hue + 7) % 360;
      ctx.fillStyle = `hsl(${hue} 80% 50%)`;
      ctx.fillRect(0, 0, 1280, 720);
    };
    paint();
    setInterval(paint, 100);
    return canvas.captureStream(10);
  };
};

// Simulate a Peer with no camera: the combined tier fails, audio-only passes.
const noCamera = () => {
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (c) => {
    if (c && c.video) return Promise.reject(new DOMException('no cam', 'NotFoundError'));
    return orig(c);
  };
};

// Page-side probe (evaluated in the browser).
const slotInfo = () => {
  const slots = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
  return {
    count: slots.length,
    camLabel: slots[0]?.sender.track?.label ?? null,
    camMaxBitrate: slots[0]?.sender.getParameters().encodings?.[0]?.maxBitrate ?? null,
    screenLive: slots[1]?.sender.track?.readyState === 'live',
  };
};

async function connectPair(caller, callee) {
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
  const callerCtx = await browser.newContext(ctxOpts);
  const calleeCtx = await browser.newContext(ctxOpts);
  await callerCtx.addInitScript(stubDisplayMedia);
  await calleeCtx.addInitScript(stubDisplayMedia);
  const caller = await callerCtx.newPage();
  const callee = await calleeCtx.newPage();

  await connectPair(caller, callee);
  check(true, 'call connected (setup)');
  const rawLabel = await caller.evaluate(
    () => document.getElementById('localVideo').srcObject.getVideoTracks()[0].label,
  );

  check(
    (await caller.evaluate(
      () => window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video').length,
    )) === 1,
    'baseline: exactly one video slot (the camera)',
  );

  // ── Share: a second slot appears, the camera keeps flowing ──
  await wake(caller);
  await caller.click('#shareScreen');
  await waitFor(
    caller,
    () => document.getElementById('shareScreen').getAttribute('aria-pressed') === 'true',
    'share activates',
  );
  await waitFor(
    caller,
    () => {
      const s = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
      return s.length === 2 && s[1].sender.track?.readyState === 'live';
    },
    'screen occupies the second video slot',
  );
  const during = await caller.evaluate(slotInfo);
  check(during.camLabel === rawLabel, 'camera slot still carries the camera track');
  await waitFor(
    caller,
    () => {
      const s = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
      return s[0].sender.getParameters().encodings?.[0]?.maxBitrate === 200000;
    },
    'camera self-caps to thumbnail quality while sharing',
  );

  // ── Viewer: screen big, face thumbnail — both alive ──
  await waitFor(
    callee,
    () => document.getElementById('stage').classList.contains('has-screen'),
    'viewer stage enters share layout',
  );
  await waitFor(
    callee,
    () => document.getElementById('remoteScreen').videoWidth > 0,
    'viewer receives live screen frames',
  );
  await waitFor(
    callee,
    () => document.getElementById('remoteVideo').videoWidth > 0,
    'viewer still receives the face',
  );
  check(
    !(await callee.evaluate(() =>
      document.getElementById('stage').classList.contains('no-remote-cam'),
    )),
    'face thumbnail is visible (camera present)',
  );

  // ── Both share at once: the slot is reused, never a third one ──
  await wake(callee);
  await callee.click('#shareScreen');
  await waitFor(
    callee,
    () => document.getElementById('shareScreen').getAttribute('aria-pressed') === 'true',
    'callee shares simultaneously',
  );
  await waitFor(
    caller,
    () => document.getElementById('stage').classList.contains('has-screen'),
    'caller sees the callee screen too',
  );
  await waitFor(
    callee,
    () =>
      window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video').length === 2,
    'bidirectional share reuses the slot (still two video slots)',
  );

  // ── Caller stops: viewer layout reverts, camera cap lifts; callee share unaffected ──
  await wake(caller);
  await caller.click('#shareScreen');
  await waitFor(
    caller,
    () => document.getElementById('shareScreen').getAttribute('aria-pressed') === 'false',
    'caller share stops',
  );
  await waitFor(
    callee,
    () => !document.getElementById('stage').classList.contains('has-screen'),
    'viewer layout reverts when the share ends',
  );
  await waitFor(
    caller,
    () => {
      const s = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
      return (s[0].sender.getParameters().encodings?.[0]?.maxBitrate ?? null) === null;
    },
    'camera thumbnail cap lifts after the share',
  );
  check(
    await caller.evaluate(() => document.getElementById('stage').classList.contains('has-screen')),
    'caller still sees the callee share (independent directions)',
  );

  // ── Background Blur + share: camera slot swaps to canvas, screen untouched ──
  await wake(caller);
  await caller.click('#settingsBtn');
  await caller.waitForSelector('#settingsPanel:not(.is-hidden)', { timeout: 5000 });
  await caller.click('#settingsPanel .blur-seg button[data-blur="on"]');
  await waitFor(caller, () => window.__blurOn?.() === true, 'blur comes up mid-call', 60000);
  await caller.click('#settingsBtn'); // close the panel again
  await wake(caller);
  await caller.click('#shareScreen');
  await waitFor(
    caller,
    () => {
      const s = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
      return s.length === 2 && s[1].sender.track?.readyState === 'live';
    },
    'restarting a share reuses the slot with blur active',
  );
  const blurred = await caller.evaluate(slotInfo);
  check(blurred.camLabel !== rawLabel, 'camera slot carries the blurred canvas track');
  await waitFor(
    callee,
    () => document.getElementById('stage').classList.contains('has-screen'),
    'viewer sees the restarted share',
  );
  await wake(caller);
  await caller.click('#settingsBtn');
  await caller.waitForSelector('#settingsPanel:not(.is-hidden)', { timeout: 5000 });
  await caller.click('#settingsPanel .blur-seg button[data-blur="off"]');
  await waitFor(caller, () => window.__blurOn?.() === false, 'blur off mid-share');
  const unblurred = await caller.evaluate(slotInfo);
  check(unblurred.camLabel === rawLabel, 'camera slot back to the raw camera, mid-share');
  check(unblurred.screenLive === true, 'screen slot untouched by the blur swap');

  await callerCtx.close();
  await calleeCtx.close();

  // ── Audio-only sharer: trackless camera slot keeps the mapping (ADR-0007) ──
  const audioCtx = await browser.newContext(ctxOpts);
  await audioCtx.addInitScript(stubDisplayMedia);
  await audioCtx.addInitScript(noCamera);
  const viewerCtx = await browser.newContext(ctxOpts);
  const audioOnly = await audioCtx.newPage();
  const viewer = await viewerCtx.newPage();
  await connectPair(audioOnly, viewer);
  check(true, 'audio-only call connected (setup)');
  await waitFor(
    audioOnly,
    () => {
      const s = window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
      return s.length === 1 && !s[0].sender.track;
    },
    'audio-only Peer still creates the (trackless) camera slot',
  );
  await wake(audioOnly);
  await audioOnly.click('#shareScreen');
  await waitFor(
    audioOnly,
    () =>
      window.__pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video').length === 2,
    'audio-only share lands in the second slot, not the face slot',
  );
  await waitFor(
    viewer,
    () => document.getElementById('remoteScreen').videoWidth > 0,
    'viewer receives the audio-only Peer’s screen',
  );
  await waitFor(
    viewer,
    () =>
      document.getElementById('stage').classList.contains('has-screen') &&
      document.getElementById('stage').classList.contains('no-remote-cam'),
    'no face thumbnail for a sharer without a camera',
  );
  await audioCtx.close();
  await viewerCtx.close();
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll screen-share checks passed.');
