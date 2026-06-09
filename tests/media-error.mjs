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
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nmedia-error: ALL PASS' : `\nmedia-error: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
