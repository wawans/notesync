/**
 * Draws the icons in public/ from the logo. Run it after changing the logo:
 *
 *   node scripts/icons.ts
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const BLUE = '#04709f';
const PAPER = '#fdfeff';
const folder = path.resolve(import.meta.dirname, '../public');

/** The same strokes as in src/components/Logo.tsx, a little heavier for small sizes. */
function svg(scale: number, radius: number): string {
  const margin = Number((12 - 12 * scale).toFixed(2));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <title>NoteSync</title>
  <rect width="24" height="24" rx="${radius}" fill="${BLUE}"/>
  <g transform="translate(${margin} ${margin}) scale(${scale})" fill="none"
    stroke="${PAPER}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9.6 3.5 7.4 20.5M16.6 3.5l-2.2 17"/>
    <path d="M3.5 9h17.5M18.4 6.2 21.2 9l-2.8 2.8"/>
    <path d="M20.5 15.5H3M5.6 12.7 2.8 15.5l2.8 2.8"/>
  </g>
</svg>
`;
}

await writeFile(path.join(folder, 'favicon.svg'), svg(0.8, 5));

const browser = await chromium.launch();
const icons = [
  { name: 'icon-192.png', size: 192, content: svg(0.66, 5.2) },
  { name: 'icon-512.png', size: 512, content: svg(0.66, 5.2) },
  // Phones cut these into a shape of their own, so the color fills the whole square.
  { name: 'icon-maskable.png', size: 512, content: svg(0.54, 0) },
  { name: 'apple-touch-icon.png', size: 180, content: svg(0.62, 0) },
];
for (const { name, size, content } of icons) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${content}`);
  await page.screenshot({ path: path.join(folder, name), omitBackground: true });
  await page.close();
}
await browser.close();
