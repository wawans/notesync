import { devices, type Page } from '@playwright/test';
import { SHOP_ENV } from '../support/shop.ts';
import { expect, test } from './fixtures.ts';

test.use({
  env: SHOP_ENV,
  offers: { currency: 'usd', freeNotes: 50, yearly: 19, once: 39 },
});

test('has a homepage that shows its own Markdown', async ({ page, server }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    const isProblem = message.type() === 'error' || message.type() === 'warning';
    // Firefox finds a small mistake in one of the fonts, and shows it anyway.
    if (isProblem && !message.text().includes('downloadable font')) problems.push(message.text());
  });
  await page.goto(server.url);
  await expect(page).toHaveTitle('NoteSync: Markdown notes in your own Google Drive');
  await expect(page.getByRole('table')).toContainText('$19 a year, or $39 once');

  const marksOf = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const { content } = getComputedStyle(element, '::before');
        return content.split('"')[1] ?? '';
      });
  expect(await marksOf('h1')).toBe('');
  await page.getByText('Markdown', { exact: true }).first().click();
  expect(await marksOf('h1')).toBe('# ');
  expect(await marksOf('main li strong')).toBe('**');
  await page.getByText('Visual', { exact: true }).first().click();
  expect(await marksOf('h1')).toBe('');
  expect(problems).toEqual([]);

  await page.getByRole('link', { name: 'Start writing' }).first().click();
  await expect(page).toHaveURL(/\/app#\/note\//);
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Welcome to NoteSync');
});

test('has a demo in the homepage that keeps nothing', async ({ page, server }) => {
  await page.goto(server.url);
  await page.getByRole('link', { name: 'Try it right here' }).click();
  const demo = page.frameLocator('iframe[title="Demo of NoteSync"]');
  await expect(demo.getByRole('textbox', { name: 'Title' })).toHaveValue('Hut to hut');
  await expect(demo.getByRole('img', { name: 'The route over the pass' })).toBeVisible();
  const text = demo.getByRole('textbox', { name: 'Note text' });
  await text.press('Control+End');
  await page.keyboard.type('Bring a torch.');
  await expect(text).toContainText('Bring a torch.');
  await demo.getByRole('button', { name: 'New note' }).first().click();
  await expect(demo.locator('[data-item]')).toHaveCount(9);

  // The way from there to notes of one's own leaves the frame.
  await demo.getByRole('button', { name: 'Settings' }).click();
  await demo.getByRole('link', { name: 'Start with your own notes' }).click();
  await expect(page).toHaveURL(/\/app#\/note\//);
  await expect(page.locator('[data-item]')).toHaveCount(1);

  await page.goto(server.url);
  await page.getByRole('link', { name: 'Try it right here' }).click();
  await expect(demo.getByRole('textbox', { name: 'Title' })).toHaveValue('Hut to hut');
  await expect(demo.locator('[data-item]')).toHaveCount(8);
  await expect(text).not.toContainText('Bring a torch.');
});

test.describe('with something that everyone should know', () => {
  test.use({
    env: { ...SHOP_ENV, ANNOUNCEMENT: 'New terms from 1 March on: https://example.com/new.' },
  });

  test('says so until it was read', async ({ app, server }) => {
    const other = await app.context.newPage();
    await other.goto(app.url);
    const textIn = (page: Page) => page.getByText('New terms from 1 March on');
    await expect(textIn(other)).toBeVisible();
    await expect(textIn(app.page)).toBeVisible();
    const link = app.page.getByRole('link', { name: 'https://example.com/new', exact: true });
    await expect(link).toHaveAttribute('href', 'https://example.com/new');

    await app.page.getByRole('button', { name: 'OK' }).click();
    await expect(textIn(app.page)).toHaveCount(0);
    await expect(textIn(other)).toHaveCount(0);
    await app.page.reload();
    await expect(app.status).toHaveText('Connect Google Drive');
    await expect(textIn(app.page)).toHaveCount(0);

    // The next announcement is a new one.
    await app.page.route('**/api/auth/session', async (route) => {
      const response = await route.fetch();
      const json = { ...(await response.json()), announcement: 'We are moving' };
      await route.fulfill({ response, json });
    });
    await app.page.reload();
    await expect(app.page.getByText('We are moving')).toBeVisible();

    await other.goto(server.url);
    await expect(other.getByRole('complementary', { name: 'Announcement' })).toContainText(
      'New terms from 1 March on: https://example.com/new.',
    );
  });
});

test('has no dead links', async ({ page, server }) => {
  const seen = new Set<string>();
  const next = ['/'];
  for (let path = next.pop(); path; path = next.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    const response = await page.request.get(server.url + path);
    expect(response.status(), path).toBe(200);
    if (!response.headers()['content-type']?.includes('html') || path === '/app') continue;
    await page.goto(server.url + path);
    const links = await page.locator('a[href^="/"], link[href^="/"]').evaluateAll((all) =>
      all.map((each) => {
        const { pathname, hash } = new URL((each as HTMLAnchorElement).href);
        return { pathname, hash };
      }),
    );
    for (const { pathname, hash } of links) {
      next.push(pathname);
      if (hash) expect(pathname).toBe('/');
    }
  }
  expect([...seen]).toEqual(
    expect.arrayContaining(['/', '/app', '/demo', '/privacy', '/terms', '/licenses.txt']),
  );
  await page.goto(server.url);
  await expect(page.locator('#prices')).toHaveCount(1);
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...pixel } = devices['Pixel 7'];
  test.use({ ...pixel, isMobile: undefined, viewport: { width: 360, height: 740 } });

  test('never scrolls sideways', async ({ page, server }) => {
    for (const path of ['/', '/privacy', '/terms']) {
      await page.goto(server.url + path);
      for (const view of path === '/' ? ['Visual', 'Markdown'] : ['']) {
        if (view) await page.getByText(view, { exact: true }).first().click();
        const tooWide = await page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('pre, table')]
            .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
            .map(({ tagName, textContent }) => `${tagName} ${textContent?.slice(0, 40)}`),
        );
        expect(tooWide, `${path} ${view}`).toEqual([]);
      }
    }
  });

  test('gives the demo a page of its own', async ({ page, server }) => {
    await page.goto(server.url);
    await page.getByRole('link', { name: 'Try it right here' }).click();
    await expect(page).toHaveURL(/\/demo#\/note\//);
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Hut to hut');
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('region', { name: 'This is a demo' })).toBeVisible();
    await page.getByRole('link', { name: 'Start with your own notes' }).click();
    await expect(page).toHaveURL(/\/app/);
    await expect(page.locator('[data-item]')).toHaveCount(1);
  });
});

test.describe('with the app installed', () => {
  test.use({ contextOptions: { serviceWorkers: 'allow' } });

  test('still shows the homepage, and the app without a connection', async ({ app, server }) => {
    const { page } = app;
    await app.write('On the train', 'text');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect(app.title).toHaveValue('On the train');
    for (const path of ['/', '/privacy', '/terms']) {
      await page.goto(server.url + path);
      await expect(page.getByRole('contentinfo')).toContainText('offered by Example Notes');
    }
    server.stop();
    await page.goto(server.url);
    await expect(app.list.filter({ hasText: 'On the train' })).toBeVisible();
  });
});
