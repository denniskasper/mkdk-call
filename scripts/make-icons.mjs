// Renders the PWA icon set from the brand mark in public/favicon.svg using
// Playwright (already a dev dependency — no native SVG tooling needed).
// Run: node scripts/make-icons.mjs   (writes public/icons/*.png)
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(import.meta.dirname, '../public/icons');
mkdirSync(OUT, { recursive: true });

// The favicon's light-scheme colors, fixed: PNGs can't follow the OS theme,
// and the dark square + light glyph reads on both light and dark launchers.
const BG = '#1d1d1f';
const FG = '#fbfbfa';

/**
 * @param {object} opts
 * @param {boolean} opts.fullBleed  edge-to-edge background (maskable / iOS —
 *                                  the OS applies its own corner mask)
 * @param {number}  opts.glyphScale shrink the glyph toward the centre
 *                                  (maskable safe zone is the inner ~80%)
 */
function iconSvg({ fullBleed, glyphScale }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect fill="${BG}" width="32" height="32" ${fullBleed ? '' : 'rx="7.5"'} />
  <g fill="${FG}" stroke="${FG}"
     transform="translate(16 16) scale(${glyphScale}) translate(-16 -16)">
    <line x1="11" y1="11" x2="21" y2="21" stroke-width="2.4" stroke-linecap="round" />
    <circle cx="11" cy="11" r="3.4" />
    <circle cx="21" cy="21" r="3.4" />
  </g>
</svg>`;
}

const ICONS = [
  { file: 'icon-192.png', size: 192, fullBleed: false, glyphScale: 1 },
  { file: 'icon-512.png', size: 512, fullBleed: false, glyphScale: 1 },
  { file: 'icon-maskable-512.png', size: 512, fullBleed: true, glyphScale: 0.78 },
  { file: 'apple-touch-icon.png', size: 180, fullBleed: true, glyphScale: 0.86 },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const { file, size, fullBleed, glyphScale } of ICONS) {
  await page.setViewportSize({ width: size, height: size });
  const svg = iconSvg({ fullBleed, glyphScale });
  await page.setContent(
    `<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  );
  await page.locator('svg').screenshot({
    path: path.join(OUT, file),
    omitBackground: true, // keep the rounded corners transparent
  });
  console.log(`wrote public/icons/${file} (${size}x${size})`);
}
await browser.close();
