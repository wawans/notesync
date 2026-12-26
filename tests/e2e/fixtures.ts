import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { serve } from '@hono/node-server';
import {
  type BrowserContext,
  type BrowserContextOptions,
  test as base,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { DRIVE_SCOPE } from '../../server/google.ts';
import type { Offers } from '../../server/offers.ts';
import { Polar } from '../../server/polar.ts';
import { Shop } from '../../server/shop.ts';
import { FakeDrive } from '../support/fake-drive.ts';
import { FakePolar } from '../support/fake-polar.ts';

export { expect };

/** Google's sign-in, as far as the server and the browser get to see it. */
class FakeGoogle {
  readonly drive = new FakeDrive();
  /** What a person does on Google's consent page. */
  consent: 'allow' | 'deny' = 'allow';
  /** The files a person picks when Google shows what is in the Drive. */
  picks: string[] = [];
  /** The last page of Google that someone was sent to. */
  visited = new URLSearchParams();
  /** False after the access was withdrawn in the Google account. */
  isGrantValid = true;
  /** Browsers without a connection. Playwright would answer their requests all the same. */
  readonly offline = new Set<BrowserContext>();

  /** Stands in for the parts of Google that the server talks to. */
  readonly forServer = async (input: string, init?: RequestInit): Promise<Response> => {
    if (!input.startsWith('https://oauth2.googleapis.com/')) return this.drive.fetch(input, init);
    const form = new URLSearchParams(String(init?.body));
    if (form.get('grant_type') === 'refresh_token' && !this.isGrantValid) {
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    this.isGrantValid = true;
    const isOffline = this.visited.get('access_type') === 'offline';
    return Response.json({
      access_token: 'token',
      expires_in: 3599,
      ...(isOffline && { refresh_token: 'refresh-token' }),
      scope: DRIVE_SCOPE,
    });
  };

  /** Answers what the browser sends to Google. Nothing in these tests ever gets there. */
  async attach(context: BrowserContext): Promise<void> {
    // Redirects can't be intercepted, so the way to Google is cut short before it starts.
    await context.route(/\/api\/auth\/(login|pick)/, async (route) => {
      const url = new URL(route.request().url());
      const headers = { ...(await route.request().allHeaders()), host: url.host };
      url.hostname = '127.0.0.1';
      const response = await route.fetch({ url: url.href, headers, maxRedirects: 0 });
      this.visited = new URL(response.headers().location ?? '').searchParams;
      const back = new URL(this.visited.get('redirect_uri') ?? '');
      back.searchParams.set('state', this.visited.get('state') ?? '');
      if (this.consent === 'allow') back.searchParams.set('code', 'code');
      else back.searchParams.set('error', 'access_denied');
      if (this.consent === 'allow' && this.visited.get('trigger_onepick') === 'true') {
        back.searchParams.set('picked_file_ids', this.picks.join(','));
        for (const id of this.picks) this.drive.hidden.delete(id);
      }
      // Not another redirect, because WebKit doesn't take those from a test.
      await route.fulfill({
        headers: {
          'content-type': 'text/html',
          'set-cookie': response.headers()['set-cookie'] ?? '',
        },
        body: `<meta http-equiv="refresh" content="0; url=${back.href.replaceAll('&', '&amp;')}">`,
      });
    });
    await context.route('https://www.googleapis.com/**', async (route) => {
      if (this.offline.has(context)) return route.abort('internetdisconnected');
      const request = route.request();
      try {
        const response = await this.drive.fetch(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: new Uint8Array(request.postDataBuffer() ?? []),
        });
        await route.fulfill({
          status: response.status,
          headers: {
            'content-type': 'text/plain',
            ...Object.fromEntries(response.headers),
            'access-control-allow-origin': '*',
            'access-control-expose-headers': 'location, range',
          },
          body: Buffer.from(await response.arrayBuffer()),
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
  }
}

/** The pages of Polar where people pay, and where they find their invoices. */
async function attachPolar(context: BrowserContext, polar: FakePolar): Promise<void> {
  await context.route('https://sandbox.polar.sh/**', async (route) => {
    const url = new URL(route.request().url());
    const [, kind, id = '', isPaid] = url.pathname.split('/');
    const show = (body: string) => route.fulfill({ contentType: 'text/html', body });
    if (kind === 'portal') return show(`<a href="${url.searchParams.get('to')}">Back</a>`);
    if (isPaid) {
      const next = polar.pay(url.href.replace('/paid', ''));
      return show(`<meta http-equiv="refresh" content="0; url=${next}">`);
    }
    const back = polar.checkouts.get(id)?.return_url;
    return show(
      `<h1>Checkout, ${url.searchParams.get('theme')}</h1><a href="/checkout/${id}/paid">Pay</a> <a href="${back}">Back</a>`,
    );
  });
}

/** One browser window with the app in it. */
export class Device {
  readonly page: Page;
  readonly context: BrowserContext;
  /** The address of the app. */
  readonly url: string;
  readonly #google: FakeGoogle | undefined;

  constructor(page: Page, url: string, google?: FakeGoogle) {
    this.page = page;
    this.context = page.context();
    this.url = url;
    this.#google = google;
  }

  async setOffline(isOffline: boolean): Promise<void> {
    if (isOffline) this.#google?.offline.add(this.context);
    else this.#google?.offline.delete(this.context);
    await this.context.setOffline(isOffline);
  }

  async open(hash = ''): Promise<void> {
    await this.page.goto(this.url + hash);
    await expect(this.page.getByRole('region').first()).toBeVisible();
    await this.page.evaluate(() => document.fonts.ready.then(() => {}));
  }

  get list(): Locator {
    return this.page.locator('[data-item]');
  }

  get sidebar(): Locator {
    return this.page.getByRole('navigation', { name: 'Library' });
  }

  get note(): Locator {
    return this.page.getByRole('region', { name: 'Note', exact: true });
  }

  get title(): Locator {
    return this.page.getByRole('textbox', { name: 'Title' });
  }

  get text(): Locator {
    return this.page.getByRole('textbox', { name: 'Note text' });
  }

  get preview(): Locator {
    return this.page.locator('.prose:not(.cm-table-widget, .embed-text)');
  }

  async view(name: 'Visual' | 'Markdown' | 'Split' | 'Preview'): Promise<void> {
    await this.page.getByRole('button', { name, exact: true }).click();
  }

  /** Creates a note the way a person does, with plain Markdown pasted as its text. */
  async write(title: string, text = ''): Promise<void> {
    await this.page.keyboard.press('Alt+n');
    await expect(this.title).toBeFocused();
    await this.page.keyboard.type(title);
    await this.page.keyboard.press('Enter');
    await this.paste(text);
  }

  async paste(text: string): Promise<void> {
    await this.text.evaluate((element, data) => {
      const clipboardData = new DataTransfer();
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
      // Firefox replaces the given object with one of its own, so it is filled only now.
      event.clipboardData?.setData('text/plain', data);
      element.dispatchEvent(event);
    }, text);
  }

  /** Pastes or drops files into the text. They are dropped where the pointer would be. */
  async addFiles(
    type: 'paste' | 'drop',
    files: readonly { name: string; type: string; data: Uint8Array }[],
    { target = this.text, text = '' }: { target?: Locator; text?: string } = {},
  ): Promise<void> {
    const encoded = files.map(({ data, ...rest }) => ({
      ...rest,
      data: Buffer.from(data).toString('base64'),
    }));
    await target.evaluate(
      (element, [kind, list, plain]) => {
        const transfer = new DataTransfer();
        const fill = (data: DataTransfer | null) => {
          for (const file of list) {
            const bytes = Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0));
            data?.items.add(new File([bytes], file.name, { type: file.type }));
          }
          if (plain) data?.setData('text/plain', plain);
        };
        const options = { bubbles: true, cancelable: true };
        if (kind === 'paste') {
          const event = new ClipboardEvent('paste', { clipboardData: transfer, ...options });
          fill(event.clipboardData);
          element.dispatchEvent(event);
          return;
        }
        fill(transfer);
        const { left, top } = element.getBoundingClientRect();
        const at = { clientX: left + 5, clientY: top + 5, dataTransfer: transfer, ...options };
        element.dispatchEvent(new DragEvent('dragover', at));
        element.dispatchEvent(new DragEvent('drop', at));
      },
      [type, encoded, text] as const,
    );
  }

  async openNote(title: string): Promise<void> {
    const named = this.page.getByText(title, { exact: true });
    await this.list.filter({ has: named }).getByRole('link').click();
    const heading = this.page.locator('.note-title:visible').first();
    const read = (element: Element) =>
      element instanceof HTMLTextAreaElement ? element.value : element.textContent;
    await expect.poll(() => heading.evaluate(read)).toBe(title);
  }

  /** Changes the list to what one of the entries in the sidebar shows. */
  async openView(name: 'All notes' | 'Files' | 'Elsewhere in Drive' | 'Trash'): Promise<void> {
    await this.sidebar.getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(this.page.getByRole('region', { name, exact: true })).toBeVisible();
  }

  /** The text of the open note, exactly as it is stored. */
  source(): Promise<string> {
    return this.page.evaluate(async () => {
      const id = decodeURIComponent(window.location.hash.split('/note/')[1] ?? '');
      // Changes reach the database after a short pause.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('notesync');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const row = await new Promise<{ row: { content: string } } | undefined>((resolve) => {
        const request = db.transaction('notes').objectStore('notes').get(id);
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return row?.row.content ?? '';
    });
  }

  get status(): Locator {
    return this.sidebar.locator('[aria-live]');
  }

  async connect(): Promise<void> {
    await this.sidebar.getByRole('button', { name: 'Connect Google Drive' }).click();
    await this.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Connect Google Drive' })
      .click();
    await expect(this.page.getByText('Google Drive is connected.')).toBeVisible();
    await this.synced();
  }

  /** Waits until there is nothing left to send. */
  async synced(): Promise<void> {
    await expect(this.status).toHaveText(/^Synced/, { timeout: 15_000 });
    await expect(this.page.getByLabel('Not in Google Drive yet')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(this.status).toHaveText(/^Synced/);
  }

  async syncNow(): Promise<void> {
    await this.page.keyboard.press('Control+s');
    await this.synced();
  }
}

/** Serves the built app on a free port. */
export async function startServer(
  clientDir: string,
  env: Parameters<typeof loadConfig>[0],
  fetcher?: typeof fetch,
): Promise<{ url: string; stop: () => void }> {
  const app = createApp({
    config: loadConfig(env),
    clientDir: path.relative(process.cwd(), clientDir),
    fetcher,
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.close();
      if ('closeAllConnections' in server) server.closeAllConnections();
    },
  };
}

interface Fixtures {
  /** The settings of the server. */
  env: Record<string, string>;
  /** What is for sale. Needs a server that has something to sell. */
  offers: Offers | null;
  google: FakeGoogle;
  polar: FakePolar;
  /** The built app. */
  clientDir: string;
  server: { url: string; stop: () => void };
  /** Opens the app in a browser of its own, as on another computer or phone. */
  newDevice: (options?: BrowserContextOptions) => Promise<Device>;
  app: Device;
}

export const test = base.extend<Fixtures>({
  env: [{ GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret' }, { option: true }],
  offers: [null, { option: true }],

  // biome-ignore lint/correctness/noEmptyPattern: Playwright insists on a pattern here
  google: async ({}, use) => use(new FakeGoogle()),

  polar: async ({ offers }, use) => {
    const polar = new FakePolar();
    const fetcher = polar.fetch as typeof fetch;
    const shop = new Shop({
      polar: new Polar({ token: polar.token, isSandbox: true, fetcher }),
      isTest: true,
      log: () => {},
    });
    if (offers) await shop.change(offers);
    await use(polar);
  },

  // biome-ignore lint/correctness/noEmptyPattern: the same
  clientDir: async ({}, use) => use(path.resolve(import.meta.dirname, '../../dist')),

  server: async ({ google, polar, clientDir, env }, use) => {
    const fetcher = (input: string, init?: RequestInit) =>
      input.includes('.polar.sh/') ? polar.fetch(input, init) : google.forServer(input, init);
    const server = await startServer(clientDir, env, fetcher as typeof fetch);
    await use(server);
    server.stop();
  },

  newDevice: async ({ browser, google, polar, server }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await browser.newContext(options);
      contexts.push(context);
      await google.attach(context);
      await attachPolar(context, polar);
      return new Device(await context.newPage(), `${server.url}/app`, google);
    });
    for (const context of contexts) await context.close();
  },

  app: async ({ newDevice, contextOptions }, use) => {
    const device = await newDevice(contextOptions);
    await device.open();
    await use(device);
  },
});
