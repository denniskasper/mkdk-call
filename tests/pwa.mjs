// Feature test for backlog #8: installable PWA. Verifies the manifest contract
// (what the browser's installability check reads), the icon set, and that the
// no-cache service worker registers, takes control, and doesn't break the app.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:pwa
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  // ── Manifest contract ──
  const res = await fetch(`${BASE}/manifest.webmanifest`);
  check(res.ok, 'manifest.webmanifest is served');
  const manifest = await res.json();
  check(manifest.name === 'mkdk·call', 'manifest carries the app name');
  check(manifest.display === 'standalone', 'display is standalone (own window)');
  check(manifest.start_url === '/', 'start_url is the landing page');
  const sizes = (manifest.icons ?? []).map((i) => i.sizes);
  check(sizes.includes('192x192') && sizes.includes('512x512'), 'icon set covers 192 + 512');
  check(
    (manifest.icons ?? []).some((i) => i.purpose === 'maskable'),
    'a maskable icon is declared (Android adaptive)',
  );
  for (const icon of manifest.icons ?? []) {
    const r = await fetch(`${BASE}${icon.src}`);
    check(
      r.ok && (r.headers.get('content-type') ?? '').includes('image/png'),
      `icon resolves: ${icon.src}`,
    );
  }

  // ── Service worker registers and takes control ──
  const page = await (await browser.newContext({ permissions: ['camera', 'microphone'] })).newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  check(
    await page.evaluate(() => !!document.querySelector('link[rel="manifest"]')),
    'page links the manifest',
  );
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
    timeout: 15000,
  });
  check(true, 'service worker is active and controlling the page');

  // ── The controlled app still works (passthrough fetch, no caching) ──
  await page.reload({ waitUntil: 'load' });
  await page.click('#createCall');
  await page.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  check(true, 'app boots into Pre-join under service-worker control');
  const cached = await page.evaluate(async () => (await caches.keys()).length);
  check(cached === 0, 'the worker caches nothing (no stale clients)');
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\npwa: ALL PASS' : `\npwa: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
