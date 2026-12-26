/**
 * Takes the pictures of the homepage. Run it after changing how the app looks:
 *
 *   npm run build && node scripts/pictures.ts && npm run build
 */

import { writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { type Browser, chromium } from '@playwright/test';
import { createApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';

const root = path.resolve(import.meta.dirname, '..');

const config = loadConfig({ OPERATOR_NAME: 'Example', OPERATOR_EMAIL: 'hello@example.com' });
const app = createApp({ config, clientDir: path.relative(process.cwd(), path.join(root, 'dist')) });
const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
await new Promise((resolve) => server.once('listening', resolve));
const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The app with its example notes, as large as the homepage shows it. */
async function takeDemo(browser: Browser, colorScheme: 'light' | 'dark'): Promise<Buffer> {
  const context = await browser.newContext({
    colorScheme,
    deviceScaleFactor: 2,
    viewport: { width: 1200, height: 740 },
  });
  const page = await context.newPage();
  await page.goto(`${address}/demo`);
  // On the homepage, the card that explains the demo is missing.
  await page.addStyleTag({ content: '[aria-labelledby="demo-card"] { display: none }' });
  await page.getByRole('img', { name: 'The route over the pass' }).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  await page.waitForTimeout(500);
  const png = (await page.screenshot()).toString('base64');
  // Browsers can turn it into the much smaller WebP format.
  const webp = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext('2d')?.drawImage(picture, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 });
    return btoa(
      Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(''),
    );
  }, png);
  const picture = Buffer.from(webp, 'base64');
  await writeFile(path.join(root, `src/site/demo-${colorScheme}.webp`), picture);
  await context.close();
  return picture;
}

/** What other websites show next to a link to the homepage. */
async function takeShare(browser: Browser, demo: Buffer): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 } });
  const page = await context.newPage();
  // The one in the build was taken before the last change.
  await page.route('**/demo-light*', (route) =>
    route.fulfill({ body: demo, contentType: 'image/webp' }),
  );
  await page.goto(address);
  await page.addStyleTag({
    content: '.bar nav, .hero .actions, .switch { display: none !important }',
  });
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(root, 'public/share.png') });
  await context.close();
}

const browser = await chromium.launch();
const [light] = await Promise.all([takeDemo(browser, 'light'), takeDemo(browser, 'dark')]);
await takeShare(browser, light);
await browser.close();
server.close();
