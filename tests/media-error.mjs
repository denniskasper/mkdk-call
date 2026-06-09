// Media-failure UX in Pre-join: when getUserMedia fails, a persistent,
// cause-specific error state must replace the old transient toast, Join must be
// gated, and Try again must recover once the user fixes the problem.
//
// Headless Chromium cannot produce a real NotAllowedError (and CDP permission
// grants cannot enable media without the fake-UI flag), so denial is simulated
// by overriding getUserMedia via an init script; "fixing" it flips a flag and
// the retry then hits the real fake-device pipeline.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:media
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const DENY_SCRIPT = (errorName) => `
  window.__mediaErr = ${JSON.stringify(errorName)};
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (c) =>
    window.__mediaErr
      ? Promise.reject(new DOMException('simulated', window.__mediaErr))
      : orig(c);
`;

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

try {
  // ── Scenario 1: permission denied, then fixed ──
  const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await ctx.addInitScript(DENY_SCRIPT('NotAllowedError'));
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.click('#createCall');
  await page.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });

  await page.waitForSelector('#mediaError:not(.is-hidden)', { timeout: 10000 });
  check(true, 'a persistent media-error state appears when access fails');
  const title = (await page.textContent('#mediaErrorTitle')) ?? '';
  check(/blocked/i.test(title), `denied error names the cause (got: "${title.trim()}")`);
  const text = (await page.textContent('#mediaErrorText')) ?? '';
  check(/address bar|site settings/i.test(text), 'guidance tells the user where to fix it');
  check(await page.isDisabled('#joinCall'), 'Join is disabled while media is unavailable');
  check(
    (await page.evaluate(() => document.querySelector('#prejoin .mic-select')?.options.length ?? 0)) >
      0,
    'device pickers still list (unnamed) devices',
  );

  // The user "fixes" the permission, then retries.
  await page.evaluate(() => {
    window.__mediaErr = '';
  });
  await page.click('#retryMedia');
  await page.waitForFunction(
    () => {
      const v = document.getElementById('previewVideo');
      return !!v && v.videoWidth > 0;
    },
    null,
    { timeout: 10000 },
  );
  check(true, 'Try again recovers to a live preview');
  check(
    await page.evaluate(() => document.getElementById('mediaError').classList.contains('is-hidden')),
    'the error state clears after recovery',
  );
  check(!(await page.isDisabled('#joinCall')), 'Join is re-enabled after recovery');
  await ctx.close();

  // ── Scenario 2: no devices at all → different guidance ──
  const ctx2 = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await ctx2.addInitScript(DENY_SCRIPT('NotFoundError'));
  const page2 = await ctx2.newPage();
  await page2.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page2.click('#createCall');
  await page2.waitForSelector('#mediaError:not(.is-hidden)', { timeout: 10000 });
  const title2 = (await page2.textContent('#mediaErrorTitle')) ?? '';
  check(/no camera or microphone/i.test(title2), `missing-device error has its own copy (got: "${title2.trim()}")`);
  await ctx2.close();

  // ── Scenario 3: mic works, camera missing → audio-only + auto-recovery ──
  const ctx3 = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await ctx3.addInitScript(`
    window.__noVideo = true;
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => {
      if (window.__noVideo && c && c.video) {
        return c.audio ? orig({ audio: c.audio }) : Promise.reject(new DOMException('x', 'NotFoundError'));
      }
      return orig(c);
    };
    const origEnum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    navigator.mediaDevices.enumerateDevices = async () => {
      const all = await origEnum();
      return window.__noVideo ? all.filter((d) => d.kind !== 'videoinput') : all;
    };
  `);
  const page3 = await ctx3.newPage();
  await page3.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page3.click('#createCall');
  await page3.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await page3.waitForFunction(
    () => /no camera/i.test(document.getElementById('previewOffText')?.textContent ?? ''),
    null,
    { timeout: 10000 },
  );
  check(true, 'missing camera degrades to an explicit audio-only state');
  check(!(await page3.isDisabled('#joinCall')), 'audio-only join stays possible');
  await page3.waitForSelector('#retryCamera:not(.is-hidden)', { timeout: 5000 });
  check(true, 'audio-only state offers its own Try again');
  await page3.waitForFunction(
    () => {
      const sel = document.querySelector('#prejoin .cam-select');
      return sel?.disabled && /no camera found/i.test(sel.options[0]?.textContent ?? '');
    },
    null,
    { timeout: 5000 },
  );
  check(true, 'empty camera dropdown says "No camera found" instead of staying blank');

  // Plug the camera in: devicechange should recover automatically — no reload.
  await page3.evaluate(() => {
    window.__noVideo = false;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  await page3.waitForFunction(
    () => {
      const v = document.getElementById('previewVideo');
      return !!v && v.videoWidth > 0;
    },
    null,
    { timeout: 10000 },
  );
  check(true, 'plugging a camera in recovers the preview automatically (devicechange)');
  await page3.waitForFunction(
    () => {
      const sel = document.querySelector('#prejoin .cam-select');
      return !!sel && !sel.disabled && sel.options.length > 0;
    },
    null,
    { timeout: 5000 },
  );
  check(true, 'camera dropdown lists the new device after recovery');
  await ctx3.close();

  // ── Scenario 4: camera BLOCKED in the browser, mic allowed → audio-only join ──
  // (A camera-only block denies the combined request; the audio tier must still run.)
  const ctx4 = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await ctx4.addInitScript(`
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) =>
      c && c.video
        ? Promise.reject(new DOMException('camera blocked', 'NotAllowedError'))
        : orig(c);
  `);
  const page4 = await ctx4.newPage();
  await page4.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page4.click('#createCall');
  await page4.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await page4.waitForFunction(
    () => /no camera/i.test(document.getElementById('previewOffText')?.textContent ?? ''),
    null,
    { timeout: 10000 },
  );
  check(true, 'a camera-only browser block degrades to audio-only (no hard error wall)');
  check(!(await page4.isDisabled('#joinCall')), 'the call can be entered without the camera');
  check(
    await page4.evaluate(() => document.getElementById('mediaError').classList.contains('is-hidden')),
    'the blocking error card is not shown when the mic still works',
  );
  await ctx4.close();
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nmedia-error: ALL PASS' : `\nmedia-error: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
