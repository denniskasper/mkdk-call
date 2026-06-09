// Force-relay test (Phase 5, Tier-2): proves the coturn TURN path works.
// With iceTransportPolicy='relay' (?relay flag) the browser gathers ONLY relay
// candidates, so a successful connection means media is flowing through coturn
// using the time-limited credentials minted by the server. Also inspects
// getStats() to confirm the selected local candidate is of type 'relay'.
//
// Expects coturn + a TURN-enabled app server already running; see
// scripts/relay-check.sh which orchestrates both. Run: pnpm test:relay
import { chromium } from '@playwright/test';

const BASE = process.env.RELAY_BASE_URL ?? 'http://localhost:8796';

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

try {
  const ctxOpts = { permissions: ['camera', 'microphone'] };
  const caller = await (await browser.newContext(ctxOpts)).newPage();
  const callee = await (await browser.newContext(ctxOpts)).newPage();

  await caller.goto(`${BASE}/?relay=1`, { waitUntil: 'domcontentloaded' });
  await caller.click('#createCall');
  await caller.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await caller.waitForFunction(() => location.hash.length > 4, null, { timeout: 10000 });
  const link = await caller.evaluate(() => location.href);
  check(link.includes('relay=1'), 'relay debug flag is carried in the Call Link');
  await caller.click('#joinCall');

  await callee.goto(link, { waitUntil: 'domcontentloaded' });
  await callee.waitForSelector('#prejoin:not(.is-hidden)', { timeout: 10000 });
  await callee.click('#joinCall');

  // Connecting at all with relay-only ICE proves the TURN creds + server work.
  await caller.waitForSelector('#status[data-state="connected"]', { timeout: 30000 });
  await callee.waitForSelector('#status[data-state="connected"]', { timeout: 30000 });
  check(true, 'call connects with iceTransportPolicy=relay (TURN credentials valid)');

  // Confirm the negotiated path is genuinely a relay candidate.
  const candType = await caller.evaluate(async () => {
    const pc = window.__pc;
    if (!pc) return 'no-pc';
    const stats = await pc.getStats();
    const pairs = [...stats.values()].filter(
      (r) => r.type === 'candidate-pair' && r.state === 'succeeded',
    );
    const pair = pairs.find((p) => p.nominated) ?? pairs[0];
    if (!pair) return 'no-pair';
    return stats.get(pair.localCandidateId)?.candidateType ?? 'unknown';
  });
  check(candType === 'relay', `selected local ICE candidate is a TURN relay (got: ${candType})`);
} catch (err) {
  console.log('  ✗ FAIL —', err.message);
  failures += 1;
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nrelay: ALL PASS' : `\nrelay: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
