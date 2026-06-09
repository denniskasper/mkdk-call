// Safety-number verification (threat model B): both Peers must derive the SAME
// short code from the call's DTLS certificate fingerprints (an honest call),
// the code must be input-dependent (different calls → different codes), and
// confirming a match flips the chip to Verified.
// Requires a server on BASE_URL (default http://localhost:5173). Run: pnpm test:safety
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? '✓' : '✗ FAIL —'} ${label}`);
  if (!cond) failures++;
}

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

async function connectPair() {
  const o = { permissions: ['camera', 'microphone'] };
  const a = await (await browser.newContext(o)).newPage();
  const b = await (await browser.newContext(o)).newPage();
  await a.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await a.click('#createCall');
  await a.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  const link = await a.evaluate(() => location.href);
  await a.click('#joinCall');
  await b.goto(link, { waitUntil: 'domcontentloaded' });
  await b.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await b.click('#joinCall');
  await a.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  await b.waitForSelector('#status[data-state="connected"]', { timeout: 25000 });
  return [a, b];
}

async function readCode(page) {
  await page.waitForSelector('#verifyChip:not(.is-hidden)', { timeout: 10000 });
  await page.click('#verifyChip');
  await page.waitForSelector('#verifyOverlay:not(.is-hidden)', { timeout: 5000 });
  const emoji = (await page.textContent('#verifyEmoji'))?.trim() ?? '';
  const digits = (await page.textContent('#verifyDigits'))?.trim() ?? '';
  return { emoji, digits };
}

try {
  // ── Call 1: identical codes on both screens ──
  const [a, b] = await connectPair();
  const codeA = await readCode(a);
  const codeB = await readCode(b);
  check(codeA.emoji.length > 0, 'caller derives a safety code');
  check(codeA.emoji === codeB.emoji, 'both Peers show the SAME emoji code');
  check(codeA.digits === codeB.digits, 'both Peers show the SAME digit code');
  check(codeA.emoji.split(' ').length === 6, 'emoji code has 6 symbols');
  check(/^\d{4} \d{4} \d{4}$/.test(codeA.digits), 'digit code is 3 groups of 4');

  // Confirming the match flips the chip to Verified.
  await a.click('#verifyMatch');
  await a.waitForSelector('#verifyOverlay.is-hidden', { state: 'attached', timeout: 5000 });
  const chipText = (await a.textContent('#verifyChipText'))?.trim();
  check(chipText === 'Verified', '"They match" flips the chip to Verified');
  check(
    (await a.getAttribute('#verifyChip', 'data-verified')) === 'true',
    'verified state is reflected on the chip',
  );
  const [ctxA, ctxB] = [a.context(), b.context()];
  await ctxA.close();
  await ctxB.close();

  // ── Call 2: a different call yields a different code ──
  const [c, d] = await connectPair();
  const codeC = await readCode(c);
  check(
    codeC.emoji !== codeA.emoji || codeC.digits !== codeA.digits,
    'a new call derives a different code (input-dependent)',
  );
  await c.context().close();
  await d.context().close();
} catch (e) {
  console.log('  ✗ FAIL —', e.message);
  failures++;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nsafety: ALL PASS' : `\nsafety: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
