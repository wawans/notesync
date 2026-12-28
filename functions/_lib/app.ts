/*
 * The routes of a private copy (no operator, no Polar) for Cloudflare Pages Functions. It is a
 * port of what server/app.ts does for GET /healthz and /api/*, so that the client in
 * src/sync/session.ts talks to either of them. If you change the sign-in there, change it here.
 */
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  authorizationUrl,
  DRIVE_SCOPE,
  exchangeCode,
  GrantRejected,
  pickerUrl,
  refreshAccessToken,
  type TokenSet,
} from '../../server/google.ts';
import { type Bindings, ConfigError, type FunctionsConfig, readConfig } from './config.ts';
import { Sealer } from './sealer.ts';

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
const APP_PATH = '/app';

/** What the callback tells the app, as /app?drive=<result>. */
type ConnectResult =
  | 'connected'
  /** Followed by #files=<id>,<id> */
  | 'picked'
  | 'unpicked'
  | 'no-files'
  | 'denied'
  | 'no-access'
  | 'expired'
  | 'failed';

interface Setup {
  config: FunctionsConfig;
  sealer: Sealer | null;
}

type AppEnv = { Bindings: Bindings; Variables: { setup: Setup } };

export interface FunctionsOptions {
  fetcher?: typeof fetch;
  log?: (message: string) => void;
}

/** A Worker may serve many requests, and deriving the key is the only costly part of one. */
let cached: { secret: string; sealer: Sealer } | undefined;
function sealerFor(secret: string): Sealer {
  if (cached?.secret !== secret) cached = { secret, sealer: new Sealer(secret) };
  return cached.sealer;
}

const randomState = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

export function createFunctionsApp({
  fetcher = (input, init) => fetch(input, init),
  log = (message) => console.error(message),
}: FunctionsOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  type Ctx = Context<AppEnv>;
  const setupOf = (c: Ctx): Setup => c.get('setup');

  /** Behind Cloudflare the origin of the request is the one of the browser. */
  const publicOrigin = (c: Ctx): string => setupOf(c).config.publicUrl ?? new URL(c.req.url).origin;
  const redirectUri = (c: Ctx): string => `${publicOrigin(c)}/api/auth/callback`;
  const isHttps = (c: Ctx): boolean => publicOrigin(c).startsWith('https://');

  function writeCookie(c: Ctx, name: string, value: string, maxAge: number): void {
    setCookie(c, name, value, {
      path: COOKIE_PATH,
      httpOnly: true,
      secure: isHttps(c),
      sameSite: 'Lax',
      maxAge,
    });
  }

  function clearCookie(c: Ctx, name: string): void {
    deleteCookie(c, name, { path: COOKIE_PATH, secure: isHttps(c) });
  }

  async function readRefreshToken(c: Ctx): Promise<string | null> {
    const cookie = getCookie(c, SESSION_COOKIE);
    const { sealer } = setupOf(c);
    return cookie && sealer ? sealer.open(cookie) : null;
  }

  /** Trades the session cookie for an access token. Throws `GrantRejected` if nobody is signed in. */
  async function openSession(c: Ctx): Promise<TokenSet> {
    const { config, sealer } = setupOf(c);
    const refreshToken = await readRefreshToken(c);
    if (!config.google || !sealer || !refreshToken) throw new GrantRejected('No session');
    const tokens = await refreshAccessToken(fetcher, config.google, refreshToken);
    const latest = tokens.refreshToken ?? refreshToken;
    writeCookie(c, SESSION_COOKIE, await sealer.seal(latest), SESSION_MAX_AGE);
    return tokens;
  }

  /** Remembers what to expect when the user comes back from Google. */
  async function newState(c: Ctx, sealer: Sealer, prefix = ''): Promise<string> {
    const state = prefix + randomState();
    writeCookie(c, STATE_COOKIE, await sealer.seal(state), STATE_MAX_AGE);
    return state;
  }

  app.use('*', async (c, next) => {
    await next();
    // Static files get these from the _headers file. Functions do not.
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.get('/healthz', (c) => c.text('ok'));

  // Visitors of a private copy want to get to their notes. A Function keeps the query string.
  app.get('/', (c) => c.redirect(APP_PATH + new URL(c.req.url).search));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    try {
      const config = readConfig(c.env ?? {});
      const sealer = config.google
        ? sealerFor(config.sessionSecret ?? config.google.clientSecret)
        : null;
      c.set('setup', { config, sealer });
    } catch (cause) {
      if (!(cause instanceof ConfigError)) throw cause;
      log(cause.message);
      return c.json({ error: 'misconfigured', message: cause.message }, 500);
    }
    const site = c.req.header('sec-fetch-site');
    if (c.req.method !== 'GET' && site && site !== 'same-origin') {
      return c.json({ error: 'cross_site' }, 403);
    }
    await next();
  });

  app.get('/api/auth/session', async (c) =>
    c.json({
      configured: setupOf(c).config.google !== null,
      connected: (await readRefreshToken(c)) !== null,
      redirectUri: redirectUri(c),
      hasSite: false,
      announcement: setupOf(c).config.announcement,
    }),
  );

  app.get('/api/auth/login', async (c) => {
    const { config, sealer } = setupOf(c);
    if (!config.google || !sealer) return c.redirect(`${APP_PATH}?drive=failed`);
    return c.redirect(authorizationUrl(config.google, redirectUri(c), await newState(c, sealer)));
  });

  /** Lets the user pick files in their Drive that NoteSync did not create. */
  app.get('/api/auth/pick', async (c) => {
    const { config, sealer } = setupOf(c);
    if (!config.google || !sealer) return c.redirect(`${APP_PATH}?drive=failed`);
    const who = {
      account: c.req.query('account'),
      hasSession: (await readRefreshToken(c)) !== null,
    };
    const state = await newState(c, sealer, PICK);
    return c.redirect(pickerUrl(config.google, redirectUri(c), state, who));
  });

  app.get('/api/auth/callback', async (c) => {
    const finish = (result: ConnectResult, fileIds: readonly string[] = []) => {
      clearCookie(c, STATE_COOKIE);
      // Behind a "#", the list can be as long as it wants to. No server gets to see that part.
      const files = fileIds.length > 0 ? `#files=${fileIds.join(',')}` : '';
      return c.redirect(`${APP_PATH}?drive=${result}${files}`);
    };
    const { config, sealer } = setupOf(c);
    if (!config.google || !sealer) return finish('failed');

    const stateCookie = getCookie(c, STATE_COOKIE);
    const expectedState = stateCookie ? await sealer.open(stateCookie) : null;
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
      const tokens = await exchangeCode(fetcher, config.google, code, redirectUri(c));
      if (!tokens.scopes.includes(DRIVE_SCOPE)) return finish('no-access');
      if (!isPick || !(await readRefreshToken(c))) {
        if (!tokens.refreshToken) throw new Error('Google returned no refresh token');
        writeCookie(c, SESSION_COOKIE, await sealer.seal(tokens.refreshToken), SESSION_MAX_AGE);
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

  // Nothing is for sale in a private copy.
  app.get('/api/auth/plan', (c) => c.json({ offers: null, plan: null, isAdmin: false }));

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  return app;
}
