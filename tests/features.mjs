// Feature tests for backlog #4/#5/#6: device pickers, the stats panel, and
// video-quality presets. Drives a real two-peer call with synthetic media.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:features
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const optionCount = (page, sel) =>
  page.evaluate((s) => document.querySelector(s)?.options.length ?? 0, sel);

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

  // ── Pre-join: pickers populated, quality control present ──
  await caller.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await caller.waitForFunction(
    () => document.querySelector('#prejoin .mic-select')?.options.length > 0,
    null,
    { timeout: 8000 },
  );
  check((await optionCount(caller, '#prejoin .mic-select')) > 0, 'pre-join lists microphones');
  check((await optionCount(caller, '#prejoin .cam-select')) > 0, 'pre-join lists cameras');
  const spkVisible = await caller.evaluate(() => {
    const row = document.querySelector('#prejoin .spk-setting');
    return !!row && !row.classList.contains('is-hidden');
  });
  check(spkVisible, 'speaker picker is shown where setSinkId is supported');
  check(
    (await caller.getAttribute('#prejoin .quality-seg button[data-quality="auto"]', 'aria-checked')) ===
      'true',
    'quality defaults to Auto',
  );

  // ── Select Data saver before joining; it must persist into the call ──
  await caller.click('#prejoin .quality-seg button[data-quality="saver"]');
  const link = await caller.evaluate(() => location.href);
  await caller.click('#joinCall');
  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  check(true, 'call connected (setup)');

  // Saver preset applies a 300 kbps cap on the outgoing video sender.
  await caller.waitForFunction(
    () => {
      const pc = window.__pc;
      const sender = pc?.getSenders().find((s) => s.track?.kind === 'video');
      return sender?.getParameters().encodings?.[0]?.maxBitrate === 300000;
    },
    null,
    { timeout: 10000 },
  );
  check(true, 'Data saver caps the video sender at 300 kbps');

  // Switching to HD mid-call raises the cap.
  await caller.click('#settingsBtn');
  await caller.waitForSelector('#settingsPanel:not(.is-hidden)', { timeout: 5000 });
  check(true, 'gear button opens the in-call settings popover');
  check(
    (await optionCount(caller, '#settingsPanel .mic-select')) > 0,
    'in-call popover lists devices too',
  );
  await caller.click('#settingsPanel .quality-seg button[data-quality="hd"]');
  await caller.waitForFunction(
    () => {
      const pc = window.__pc;
      const sender = pc?.getSenders().find((s) => s.track?.kind === 'video');
      return sender?.getParameters().encodings?.[0]?.maxBitrate === 2500000;
    },
    null,
    { timeout: 10000 },
  );
  check(true, 'switching to HD mid-call raises the cap to 2.5 Mbps');

  // ── Stats panel ──
  await caller.click('#status');
  await caller.waitForSelector('#statsPanel:not(.is-hidden)', { timeout: 5000 });
  check(true, 'tapping the status pill opens the stats panel');
  await caller.waitForFunction(
    () => document.getElementById('statData')?.textContent?.includes('MB'),
    null,
    { timeout: 10000 },
  );
  check(true, 'stats panel reports cumulative data (MB)');
  await caller.waitForFunction(
    () => /Direct|Relayed/.test(document.getElementById('statPath')?.textContent ?? ''),
    null,
    { timeout: 10000 },
  );
  const path = await caller.textContent('#statPath');
  check(/Direct/.test(path ?? ''), `stats panel shows the media path (got: ${path})`);
  await caller.waitForFunction(
    () => /(kbit|Mbit)\/s/.test(document.getElementById('statBitrate')?.textContent ?? ''),
    null,
    { timeout: 10000 },
  );
  check(true, 'stats panel reports a live bitrate');
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nfeatures: ALL PASS' : `\nfeatures: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
