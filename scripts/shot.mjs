// Dev helper: screenshot a URL at a given viewport.
// Usage: node scripts/shot.mjs <url> <outfile> [width] [height] [fullPage]
import { chromium } from '@playwright/test';

const [, , url, out, w = '1440', h = '900', fullPage = 'false'] = process.argv;
if (!url || !out) {
  console.error('usage: node scripts/shot.mjs <url> <outfile> [w] [h] [fullPage]');
  process.exit(1);
}

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: Number(w), height: Number(h) },
  deviceScaleFactor: 2,
});
await page.goto(url, { waitUntil: 'networkidle' });
// give fonts + entrance animations a beat to settle
await page.waitForTimeout(900);
await page.screenshot({ path: out, type: 'jpeg', quality: 82, fullPage: fullPage === 'true' });
await browser.close();
console.log('shot →', out);
