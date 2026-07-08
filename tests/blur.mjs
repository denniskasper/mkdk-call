// Background Blur test (backlog #10, ADR-0006): enabling swaps the outgoing
// video to a processed canvas track (raw camera never leaves the device),
// the preference persists per device and re-arms in Pre-join, the camera
// toggle still governs the outgoing track, and disabling restores the camera.
// Requires a dev server on BASE_URL (default http://localhost:5173).
// Run: pnpm test:blur
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

// The processed track is a canvas capture with a generated label; the camera
// track carries its device label — that difference is the assertion.
const previewTrackLabel = (page) =>
  page.evaluate(() => {
    const s = document.getElementById('previewVideo').srcObject;
    return s?.getVideoTracks()[0]?.label ?? null;
  });

const senderTrack = (page) =>
  page.evaluate(() => {
    const sender = window.__pc?.getSenders().find((s) => s.track?.kind === 'video');
    return sender?.track ? { label: sender.track.label, enabled: sender.track.enabled } : null;
  });

// The in-call chrome auto-hides after 3.5s idle — wake it before clicking.
async function wake(page) {
  await page.mouse.move(200, 200);
  await page.mouse.move(240, 240);
  await page.waitForSelector('#stage:not(.idle)', { timeout: 5000 });
}

async function waitFor(page, fn, label, timeout = 30000) {
  try {
    await page.waitForFunction(fn, null, { timeout });
    check(true, label);
    return true;
  } catch {
    check(false, label);
    return false;
  }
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

  // ── Pre-join: default Off, enable produces a canvas track ──
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  check(
    (await caller.getAttribute('#prejoin .blur-seg button[data-blur="off"]', 'aria-checked')) ===
      'true',
    'background blur defaults to Off',
  );
  await caller.waitForFunction(
    () => document.getElementById('previewVideo').srcObject?.getVideoTracks().length > 0,
    null,
    { timeout: 10000 },
  );
  const rawLabel = await previewTrackLabel(caller);
  check(!!rawLabel, 'raw camera track has a device label (baseline)');

  await caller.click('#prejoin .blur-seg button[data-blur="on"]');
  // First enable lazy-loads the WASM runtime + model — allow a generous first hit.
  await waitFor(caller, () => window.__blurOn?.() === true, 'blur pipeline comes up', 60000);
  check(
    (await previewTrackLabel(caller)) !== rawLabel,
    'preview now carries the processed canvas track',
  );
  check(
    (await caller.evaluate(() => localStorage.getItem('mkdk-blur'))) === '1',
    'preference persisted per device',
  );

  // ── Persistence: a reload lands in Pre-join and re-arms blur ──
  await caller.reload({ waitUntil: 'domcontentloaded' });
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await waitFor(
    caller,
    () => window.__blurOn?.() === true,
    'blur re-arms from storage after reload',
  );
  check(
    (await caller.getAttribute('#prejoin .blur-seg button[data-blur="on"]', 'aria-checked')) ===
      'true',
    'toggle reflects the re-armed state',
  );

  // ── In-call: the blurred track is what is sent ──
  const link = await caller.evaluate(() => location.href);
  await caller.click('#joinCall');
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'call connected (setup)');

  const sent = await senderTrack(caller);
  check(!!sent && sent.label !== rawLabel, 'outgoing sender carries the processed canvas track');
  await waitFor(
    callee,
    () => document.getElementById('remoteVideo').videoWidth > 0,
    'callee receives live (blurred) video frames',
    15000,
  );

  // ── Camera toggle governs the processed track too ──
  await wake(caller);
  await caller.click('#toggleCam');
  await waitFor(
    caller,
    () => {
      const sender = window.__pc?.getSenders().find((s) => s.track?.kind === 'video');
      return sender?.track?.enabled === false;
    },
    'camera off disables the outgoing processed track',
  );
  await caller.click('#toggleCam');
  await waitFor(
    caller,
    () => {
      const sender = window.__pc?.getSenders().find((s) => s.track?.kind === 'video');
      return sender?.track?.enabled === true;
    },
    'camera back on re-enables it',
  );

  // ── Disable mid-call: the raw camera returns via replaceTrack ──
  await wake(caller);
  await caller.click('#settingsBtn');
  await caller.waitForSelector('#settingsPanel:not(.is-hidden)', { timeout: 5000 });
  await caller.click('#settingsPanel .blur-seg button[data-blur="off"]');
  await waitFor(caller, () => window.__blurOn?.() === false, 'blur tears down on Off');
  const restored = await senderTrack(caller);
  check(restored?.label === rawLabel, 'outgoing sender is the raw camera track again');
  check(
    (await caller.evaluate(() => localStorage.getItem('mkdk-blur'))) === '0',
    'preference cleared on manual Off',
  );
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll background-blur checks passed.');
