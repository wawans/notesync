import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { version } from '../../server/about.ts';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { mergeText } from '../../src/sync/merge.ts';
import { ShopWorld } from '../support/shop.ts';

const OPERATOR = {
  OPERATOR_NAME: 'Müller & <Söhne>',
  OPERATOR_EMAIL: 'hello@example.com',
  OPERATOR_ADDRESS: 'Example Street 1, 12345 Example City',
  PUBLIC_URL: 'https://notes.example.com',
};

/** Text without tags, the way people read it. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ');

let dir: string;
const open = (env: Record<string, string>) =>
  createApp({ config: loadConfig(env), clientDir: path.relative(process.cwd(), dir) });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'notesync-site-'));
  await writeFile(path.join(dir, 'index.html'), '<title>NoteSync</title>');
  await writeFile(
    path.join(dir, 'site.html'),
    '<html><head><!--head--></head><body><!--body--></body></html>',
  );
});

afterAll(() => rm(dir, { recursive: true }));

describe('a copy for the public', () => {
  test('has a homepage, a privacy policy and terms, all with a link to each other', async () => {
    const app = open(OPERATOR);
    for (const url of ['/', '/privacy', '/terms']) {
      const response = await app.request(url);
      expect(response.status).toBe(200);
      const page = await response.text();
      expect(page).toMatch(/^<html><head>\s*<title>[^<]*NoteSync[^<]*<\/title>/);
      expect(page).toContain(`<link rel="canonical" href="https://notes.example.com${url}" />`);
      expect(page).not.toContain('<!--');
      for (const link of ['href="/app"', 'href="/privacy"', 'href="/terms"']) {
        expect(page).toContain(link);
      }
      const policy = response.headers.get('content-security-policy');
      expect(policy).toContain("script-src 'self';");
      // The demo is in a frame on the homepage.
      expect(policy).toContain(url === '/' ? "frame-src 'self'" : "frame-src 'none'");
      expect(response.headers.get('cache-control')).toBe('no-cache');
    }
    expect(await (await app.request('/app')).text()).toBe('<title>NoteSync</title>');
    expect(await (await app.request('/api/auth/session')).json()).toMatchObject({ hasSite: true });
  });

  test('says who runs it, without trusting the name', async () => {
    const app = open(OPERATOR);
    for (const url of ['/privacy', '/terms']) {
      const page = await (await app.request(url)).text();
      expect(page).toContain('Müller &amp; &lt;Söhne&gt;');
      expect(page).toContain('Example Street 1, 12345 Example City');
      expect(page).toContain('href="mailto:hello@example.com"');
    }
    const { OPERATOR_ADDRESS: _, ...rest } = OPERATOR;
    const page = await (await open(rest).request('/privacy')).text();
    expect(page).not.toMatch(/null|undefined|false/);
  });

  test('writes about payments only where something can be for sale', async () => {
    const free = open(OPERATOR);
    const world = new ShopWorld();
    await world.setPrices({ freeNotes: 1234 });
    for (const url of ['/', '/privacy', '/terms']) {
      const without = textOf(await (await free.request(url)).text());
      const withShop = textOf(await (await world.app.request(url)).text());
      expect(without).not.toMatch(/Polar|\$|yearly|false|undefined|null/);
      expect(withShop).toMatch(url === '/' ? /\$19 a year, or \$39 once/ : /Polar Software, Inc\./);
      expect(withShop).not.toMatch(/false|undefined|null/);
    }
    const home = textOf(await (await world.app.request('/')).text());
    expect(home).toContain('Free for up to 1,234 notes.');
    expect(home).toContain('fewer than 1,234 notes');
    expect(textOf(await (await free.request('/')).text())).toContain('NoteSync is free of charge');
  });

  test('shows what everyone should know, on every page and in the app', async () => {
    const text = 'New terms & prices from 1 March: https://example.com/new?a=1&b=<2>. Questions?';
    const app = open({ ...OPERATOR, ANNOUNCEMENT: ` ${text} ` });
    for (const url of ['/', '/privacy', '/terms']) {
      const page = await (await app.request(url)).text();
      const aside = page.match(/<aside[^>]*aria-label="Announcement">(.*?)<\/aside>/s)?.[1] ?? '';
      expect(aside).toContain('href="https://example.com/new?a=1&amp;b=&lt;2&gt;"');
      expect(textOf(aside).replaceAll('&lt;', '<').replaceAll('&gt;', '>').trim()).toBe(text);
      expect(await (await open(OPERATOR).request(url)).text()).not.toContain('<aside');
    }
    const session = await (await app.request('/api/auth/session')).json();
    expect(session).toMatchObject({ announcement: text });
  });

  test('has a page for wrong addresses, but only for people', async () => {
    const app = open(OPERATOR);
    const accept = { Accept: 'text/html,*/*;q=0.8' };
    for (const url of ['/nothing', '/site.html']) {
      const response = await app.request(url, { headers: accept });
      expect(response.status).toBe(404);
      const page = await response.text();
      expect(page).toContain('There is nothing here');
      expect(page).not.toContain('canonical');
    }
    expect(await (await app.request('/assets/old.js')).text()).toBe('404 Not Found');
    expect((await app.request('/api/nothing', { headers: accept })).status).toBe(404);
  });

  test('shows an example of merging that is true', async () => {
    const page = await (await open(OPERATOR).request('/')).text();
    const figure = page.match(/<figure class="specimen merge">(.*?)<\/figure>/s)?.[1] ?? '';
    const [phone, laptop, both] = [...figure.matchAll(/<pre>(.*?)<\/pre>/gs)].map(([, text]) =>
      (text ?? '')
        .replace(/<span>.*?<\/span>/, '')
        .replace(/<[^>]+>/g, '')
        .replaceAll('&nbsp;', '')
        .trim(),
    );
    const before = '- [ ] Flour\n- [ ] Eggs';
    expect(phone).not.toBe(before);
    expect(laptop).not.toBe(before);
    expect(mergeText(before, phone ?? '', laptop ?? '')).toEqual({ clean: true, text: both });
  });
});

describe('a private copy', () => {
  test('has nothing but the app', async () => {
    const app = open({});
    const home = await app.request('/?drive=connected');
    expect(home.status).toBe(302);
    expect(home.headers.get('location')).toBe('/app?drive=connected');
    for (const url of ['/privacy', '/terms', '/site.html']) {
      expect((await app.request(url)).status).toBe(404);
    }
  });

  test('finds the app with a slash at the end as well', async () => {
    expect((await open({}).request('/app/?new')).headers.get('location')).toBe('/app?new');
  });
});

test('the version is known, for people who report a problem', () => {
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
});
