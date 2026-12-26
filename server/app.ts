import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { compress } from 'hono/compress';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ServerConfig } from './config.ts';
import {
  authorizationUrl,
  DRIVE_SCOPE,
  exchangeCode,
  fetchAccount,
  GrantRejected,
  pickerUrl,
  refreshAccessToken,
  type TokenSet,
} from './google.ts';
import { isForSale, type PlanAnswer } from './offers.ts';
import { Polar } from './polar.ts';
import { Sealer } from './seal.ts';
import { Shop } from './shop.ts';
import { shopRoutes } from './shop-routes.ts';
import { createSite } from './site/routes.ts';

const SESSION_COOKIE = 'notesync_session';
const STATE_COOKIE = 'notesync_oauth_state';
/** Browsers send the cookies to addresses below this one, and to no others. */
const COOKIE_PATH = '/api/auth';
/** Browsers cap cookie lifetime at 400 days. Every token refresh renews it. */
const SESSION_MAX_AGE = 400 * 24 * 60 * 60;
/** Finding the right files can take a while. */
const STATE_MAX_AGE = 60 * 60;
/** How the state begins if the user was sent to Google to pick files. */
const PICK = 'pick-';

/** The app, with the notes of whoever has opened it. */
const APP_PATH = '/app';
/** The same with a few example notes. The homepage shows it in a frame. */
const DEMO_PATH = '/demo';

const policyFor = (path: string): string =>
  [
    "default-src 'none'",
    "script-src 'self'",
    // CodeMirror and the toast library inject style elements at runtime.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    // Notes may embed pictures, sound and video from anywhere.
    'img-src * data: blob:',
    'media-src * data: blob:',
    "connect-src 'self' https://www.googleapis.com",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-src ${path === '/' ? "'self'" : "'none'"}`,
    `frame-ancestors ${path === DEMO_PATH ? "'self'" : "'none'"}`,
  ].join('; ');

/** What the callback tells the app, as /app?drive=<result>. */
type ConnectResult =
  | 'connected'
  /** Followed by #files=<id>,<id> */
  | 'picked'
  /** The user has turned back. */
  | 'unpicked'
  /** Google has asked, but there were no files in its answer. */
  | 'no-files'
  | 'denied'
  | 'no-access'
  | 'expired'
  | 'failed';

export interface AppOptions {
  config: ServerConfig;
  /** Folder with the built client. Leave out when something else serves the client (Vite in dev). */
  clientDir?: string;
  /** Returns site.html, the frame around the public pages. By default from the folder above. */
  readFrame?: (path: string) => Promise<string>;
  fetcher?: typeof fetch;
  log?: (message: string) => void;
}

export function createApp({
  config,
  clientDir,
  readFrame = () => readFile(path.join(clientDir ?? '', 'site.html'), 'utf8'),
  fetcher = fetch,
  log = (message) => console.error(message),
}: AppOptions): Hono {
  const app = new Hono();
  const { google, operator, sales, announcement } = config;
  const sealer = google ? new Sealer(config.sessionSecret ?? google.clientSecret) : null;
  const shop =
    sales &&
    new Shop({
      polar: new Polar({ token: sales.polarToken, isSandbox: sales.isTest, fetcher }),
      isTest: sales.isTest,
      log,
    });

  /** The origin as the browser sees it, which behind a proxy is not the origin we listen on. */
  function publicOrigin(c: Context): string {
    if (config.publicUrl) return config.publicUrl;
    const url = new URL(c.req.url);
    const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
    const proto =
      forwardedProto === 'https' || forwardedProto === 'http'
        ? forwardedProto
        : url.protocol.slice(0, -1);
    return `${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host') ?? url.host}`;
  }

  const redirectUri = (c: Context) => `${publicOrigin(c)}/api/auth/callback`;
  const isHttps = (c: Context) => publicOrigin(c).startsWith('https://');

  function writeCookie(c: Context, name: string, value: string, maxAge: number): void {
    setCookie(c, name, value, {
      path: COOKIE_PATH,
      httpOnly: true,
      secure: isHttps(c),
      sameSite: 'Lax',
      maxAge,
    });
  }

  function clearCookie(c: Context, name: string): void {
    deleteCookie(c, name, { path: COOKIE_PATH, secure: isHttps(c) });
  }

  function readRefreshToken(c: Context): string | null {
    const cookie = getCookie(c, SESSION_COOKIE);
    return cookie && sealer ? sealer.open(cookie) : null;
  }

  /** Trades the session cookie for an access token. Throws `GrantRejected` if nobody is signed in. */
  async function openSession(c: Context): Promise<TokenSet> {
    const refreshToken = readRefreshToken(c);
    if (!google || !sealer || !refreshToken) throw new GrantRejected('No session');
    const tokens = await refreshAccessToken(fetcher, google, refreshToken);
    const latest = tokens.refreshToken ?? refreshToken;
    writeCookie(c, SESSION_COOKIE, sealer.seal(latest), SESSION_MAX_AGE);
    return tokens;
  }

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const site = c.req.header('sec-fetch-site');
    if (c.req.method !== 'GET' && site && site !== 'same-origin') {
      return c.json({ error: 'cross_site' }, 403);
    }
    await next();
  });

  app.get('/healthz', (c) => c.text('ok'));

  app.get('/api/auth/session', (c) =>
    c.json({
      configured: google !== null,
      connected: readRefreshToken(c) !== null,
      redirectUri: redirectUri(c),
      hasSite: operator !== null,
      announcement,
    }),
  );

  /** Remembers what to expect when the user comes back from Google. */
  function newState(c: Context, sealer: Sealer, prefix = ''): string {
    const state = prefix + randomBytes(24).toString('base64url');
    writeCookie(c, STATE_COOKIE, sealer.seal(state), STATE_MAX_AGE);
    return state;
  }

  app.get('/api/auth/login', (c) => {
    if (!google || !sealer) return c.redirect(`${APP_PATH}?drive=failed`);
    return c.redirect(authorizationUrl(google, redirectUri(c), newState(c, sealer)));
  });

  /** Lets the user pick files in their Drive that NoteSync did not create. */
  app.get('/api/auth/pick', (c) => {
    if (!google || !sealer) return c.redirect(`${APP_PATH}?drive=failed`);
    const who = { account: c.req.query('account'), hasSession: readRefreshToken(c) !== null };
    return c.redirect(pickerUrl(google, redirectUri(c), newState(c, sealer, PICK), who));
  });

  app.get('/api/auth/callback', async (c) => {
    const finish = (result: ConnectResult, fileIds: readonly string[] = []) => {
      clearCookie(c, STATE_COOKIE);
      // Behind a "#", the list can be as long as it wants to. No server gets to see that part.
      const files = fileIds.length > 0 ? `#files=${fileIds.join(',')}` : '';
      return c.redirect(`${APP_PATH}?drive=${result}${files}`);
    };
    if (!google || !sealer) return finish('failed');

    const stateCookie = getCookie(c, STATE_COOKIE);
    const expectedState = stateCookie ? sealer.open(stateCookie) : null;
    if (!expectedState || c.req.query('state') !== expectedState) return finish('expired');
    const isPick = expectedState.startsWith(PICK);

    const error = c.req.query('error');
    if (error === 'access_denied') return finish(isPick ? 'unpicked' : 'denied');
    if (error) {
      log(`Google sign-in returned an error: ${error}`);
      return finish('failed');
    }
    const code = c.req.query('code');
    if (!code) return finish('failed');

    try {
      const tokens = await exchangeCode(fetcher, google, code, redirectUri(c));
      if (!tokens.scopes.includes(DRIVE_SCOPE)) return finish('no-access');
      if (!isPick || !readRefreshToken(c)) {
        if (!tokens.refreshToken) throw new Error('Google returned no refresh token');
        writeCookie(c, SESSION_COOKIE, sealer.seal(tokens.refreshToken), SESSION_MAX_AGE);
      }
      if (!isPick) return finish('connected');
      const picked = c.req.query('picked_file_ids')?.split(',') ?? [];
      const fileIds = picked.filter((id) => /^[\w-]+$/.test(id));
      return finish(fileIds.length > 0 ? 'picked' : 'no-files', fileIds);
    } catch (cause) {
      log(`Google sign-in failed: ${cause instanceof Error ? cause.message : cause}`);
      return finish(cause instanceof GrantRejected ? 'expired' : 'failed');
    }
  });

  /** Hands out a short-lived access token. The browser calls Drive itself. */
  app.post('/api/auth/token', async (c) => {
    try {
      const { accessToken, expiresIn } = await openSession(c);
      return c.json({ accessToken, expiresIn });
    } catch (cause) {
      if (cause instanceof GrantRejected) {
        clearCookie(c, SESSION_COOKIE);
        return c.json({ error: 'signed_out' }, 401);
      }
      log(`Token refresh failed: ${cause instanceof Error ? cause.message : cause}`);
      return c.json({ error: 'google_unavailable' }, 502);
    }
  });

  /**
   * Signs out this browser only. Revoking the token at Google would withdraw the whole grant and
   * disconnect the user's other devices too.
   */
  app.post('/api/auth/logout', (c) => {
    clearCookie(c, SESSION_COOKIE);
    return c.body(null, 204);
  });

  if (shop && sales) {
    app.route(
      COOKIE_PATH,
      shopRoutes({
        shop,
        adminEmail: sales.adminEmail,
        hasSession: (c) => readRefreshToken(c) !== null,
        whoIs: async (c) => fetchAccount(fetcher, (await openSession(c)).accessToken),
        originOf: publicOrigin,
        log,
      }),
    );
    // The first visitor should not have to wait for the prices.
    shop.settings().then(
      ({ isSaved }) => {
        if (isSaved) return;
        log('Nothing is for sale yet. Sign in as ADMIN_EMAIL, and set the prices in the settings.');
      },
      (error: Error) => log(`Could not get the prices: ${error.message}`),
    );
  } else {
    const nothing: PlanAnswer = { offers: null, plan: null, isAdmin: false };
    app.get('/api/auth/plan', (c) => c.json(nothing));
  }

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  if (clientDir) {
    app.use(compress());
    app.use(async (c, next) => {
      await next();
      c.header('Content-Security-Policy', policyFor(c.req.path));
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'no-referrer');
      c.header(
        'Cache-Control',
        // Vite puts a content hash in every file name under /assets.
        c.res.ok && c.req.path.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      );
    });
  }

  if (operator) {
    const offers =
      shop &&
      (async () => {
        const known = await shop.offers();
        return isForSale(known) ? known : null;
      });
    const site = createSite({
      operator,
      announcement,
      offers,
      readFrame,
      originOf: publicOrigin,
    });
    app.route('/', site.routes);
    app.notFound(site.notFound);
  } else {
    // Visitors of a private copy want to get to their notes.
    app.get('/', (c) => c.redirect(APP_PATH + new URL(c.req.url).search));
  }
  app.get(`${APP_PATH}/`, (c) => c.redirect(APP_PATH + new URL(c.req.url).search));

  if (clientDir) {
    app.get('/site.html', (c) => c.notFound());
    app.use(
      serveStatic({
        root: clientDir,
        rewriteRequestPath: (path) =>
          path === APP_PATH || path === DEMO_PATH ? '/index.html' : path,
      }),
    );
  }

  return app;
}
