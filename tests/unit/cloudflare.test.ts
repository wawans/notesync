import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createFunctionsApp } from '../../functions/_lib/app.ts';
import { type Bindings, ConfigError, readConfig } from '../../functions/_lib/config.ts';
import { Sealer } from '../../functions/_lib/sealer.ts';
import { headersFile, routesFile } from '../../scripts/cloudflare-files.ts';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { DRIVE_SCOPE } from '../../server/google.ts';
import { Sealer as NodeSealer } from '../../server/seal.ts';

const ORIGIN = 'https://notes.example.com';
const env: Bindings = {
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  PUBLIC_URL: ORIGIN,
};

/** Stands in for oauth2.googleapis.com. */
const google = vi.fn<typeof fetch>();
const answer = (body: object, status = 200) =>
  google.mockResolvedValueOnce(Response.json(body, { status }));
const lastForm = () =>
  Object.fromEntries(new URLSearchParams(String(google.mock.lastCall?.[1]?.body)));

const logged: string[] = [];
const app = createFunctionsApp({ fetcher: google, log: (message) => logged.push(message) });

type Jar = Record<string, string>;

/** Turns Set-Cookie headers into a jar, the way a browser would. */
function cookies(response: Response, jar: Jar = {}): Jar {
  const next = { ...jar };
  for (const header of response.headers.getSetCookie()) {
    const [pair = '', ...attributes] = header.split('; ');
    const [name = '', value = ''] = pair.split(/=(.*)/s);
    if (attributes.includes('Max-Age=0')) delete next[name];
    else next[name] = value;
  }
  return next;
}

const send = (url: string, jar: Jar = {}, init: RequestInit = {}, bindings: Bindings = env) =>
  app.request(
    `${ORIGIN}${url}`,
    {
      ...init,
      headers: {
        ...init.headers,
        Cookie: Object.entries(jar)
          .map(([name, value]) => `${name}=${value}`)
          .join('; '),
      },
    },
    bindings,
  );

const post = (url: string, jar: Jar = {}, headers: Record<string, string> = {}) =>
  send(url, jar, { method: 'POST', headers });

async function startLogin(url = '/api/auth/login', before: Jar = {}) {
  const response = await send(url, before);
  const target = new URL(response.headers.get('location') ?? '');
  const state = target.searchParams.get('state');
  return { response, target, jar: cookies(response, before), state };
}

async function signIn() {
  const { jar, state } = await startLogin();
  answer({ access_token: 'at-1', expires_in: 3599, refresh_token: 'rt-1', scope: DRIVE_SCOPE });
  const response = await send(`/api/auth/callback?code=abc&state=${state}`, jar);
  return { response, jar: cookies(response, jar) };
}

beforeEach(() => {
  google.mockReset();
  logged.length = 0;
});

describe('signing in', () => {
  test('sends the user to Google for offline access to app files only', async () => {
    const { response, target } = await startLogin();
    expect(response.status).toBe(302);
    expect(target.origin + target.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      client_id: 'client-id',
      redirect_uri: `${ORIGIN}/api/auth/callback`,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.file',
      access_type: 'offline',
      prompt: 'consent',
    });
  });

  test('remembers the state in a cookie that scripts cannot read', async () => {
    const { response, state, jar } = await startLogin();
    const cookie = response.headers
      .getSetCookie()
      .find((each) => each.startsWith('notesync_oauth_state='));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/auth(;|$)/);
    expect(cookie).toMatch(/Max-Age=3600/);
    expect(cookie).not.toContain(state ?? 'x');
    expect(state).toMatch(/^[\w-]{32}$/);
    expect(Object.keys(jar)).toEqual(['notesync_oauth_state']);
  });

  test('uses a new state every time', async () => {
    expect((await startLogin()).state).not.toBe((await startLogin()).state);
  });

  test('exchanges the code and keeps the refresh token out of reach of scripts', async () => {
    const { response, jar } = await signIn();
    expect(response.headers.get('location')).toBe('/app?drive=connected');
    expect(lastForm()).toMatchObject({
      grant_type: 'authorization_code',
      code: 'abc',
      redirect_uri: `${ORIGIN}/api/auth/callback`,
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
    const cookie = response.headers
      .getSetCookie()
      .find((each) => each.startsWith('notesync_session'));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/auth(;|$)/);
    expect(cookie).toMatch(`Max-Age=${400 * 24 * 60 * 60}`);
    expect(cookie).not.toContain('rt-1');
    // The state cookie has done its job.
    expect(Object.keys(jar)).toEqual(['notesync_session']);
  });

  test.each([
    ['a forged state', async (jar: Jar) => send('/api/auth/callback?code=abc&state=forged', jar)],
    [
      'no state cookie',
      async (_: Jar, state: string) => send(`/api/auth/callback?code=abc&state=${state}`),
    ],
    ['a missing state', async (jar: Jar) => send('/api/auth/callback?code=abc', jar)],
    [
      'a state cookie that was changed',
      async (jar: Jar, state: string) =>
        send(`/api/auth/callback?code=abc&state=${state}`, {
          notesync_oauth_state: `${jar.notesync_oauth_state?.slice(0, -2)}AA`,
        }),
    ],
  ])('refuses a callback with %s', async (_name, callback) => {
    const { jar, state } = await startLogin();
    const response = await callback(jar, state ?? '');
    expect(response.headers.get('location')).toBe('/app?drive=expired');
    expect(google).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie().join()).not.toContain('notesync_session=');
  });

  test('reports that the user said no', async () => {
    const { jar, state } = await startLogin();
    const response = await send(`/api/auth/callback?error=access_denied&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=denied');
    expect(cookies(response, jar)).toEqual({});
  });

  test('reports missing Drive permission and does not sign in', async () => {
    const { jar, state } = await startLogin();
    answer({ access_token: 'at', expires_in: 1, refresh_token: 'rt', scope: 'openid' });
    const response = await send(`/api/auth/callback?code=abc&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=no-access');
    expect(cookies(response, jar)).toEqual({});
  });

  test('reports a failed exchange', async () => {
    const { jar, state } = await startLogin();
    answer({ error: 'invalid_client', error_description: 'Unauthorized' }, 401);
    const response = await send(`/api/auth/callback?code=abc&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=failed');
    expect(logged).toEqual([expect.stringContaining('invalid_client')]);
  });

  test('reports a code that Google no longer accepts as expired', async () => {
    const { jar, state } = await startLogin();
    answer({ error: 'invalid_grant', error_description: 'Bad Request' }, 400);
    const response = await send(`/api/auth/callback?code=abc&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=expired');
  });

  test('reports an answer without a refresh token', async () => {
    const { jar, state } = await startLogin();
    answer({ access_token: 'at', expires_in: 1, scope: DRIVE_SCOPE });
    const response = await send(`/api/auth/callback?code=abc&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=failed');
    expect(cookies(response, jar)).toEqual({});
  });

  test('reports a callback without a code or an error', async () => {
    const { jar, state } = await startLogin();
    const response = await send(`/api/auth/callback?state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=failed');
  });

  test('reports an error from Google, and logs it', async () => {
    const { jar, state } = await startLogin();
    const response = await send(`/api/auth/callback?error=server_error&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=failed');
    expect(logged).toEqual([expect.stringContaining('server_error')]);
  });
});

describe('picking files', () => {
  const pick = (jar: Jar) => startLogin('/api/auth/pick?account=me%2Bnotes%40example.com', jar);

  test('shows the files of the same account, without using up another refresh token', async () => {
    const { target, state } = await pick((await signIn()).jar);
    expect(state).toMatch(/^pick-/);
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      client_id: 'client-id',
      redirect_uri: `${ORIGIN}/api/auth/callback`,
      scope: 'https://www.googleapis.com/auth/drive.file',
      prompt: 'consent',
      trigger_onepick: 'true',
      allow_multiple: 'true',
      access_type: 'online',
      login_hint: 'me+notes@example.com',
    });
  });

  test('hands what was picked to the app and leaves the session alone', async () => {
    const before = (await signIn()).jar;
    const { jar, state } = await pick(before);
    answer({ access_token: 'at-2', expires_in: 3599, scope: DRIVE_SCOPE });
    const response = await send(
      `/api/auth/callback?state=${state}&picked_file_ids=1aB-c%2C2d_E&code=abc`,
      jar,
    );
    expect(response.headers.get('location')).toBe('/app?drive=picked#files=1aB-c,2d_E');
    expect(lastForm()).toMatchObject({ grant_type: 'authorization_code', code: 'abc' });
    expect(cookies(response, jar)).toEqual(before);
  });

  test('signs in as well if there is no session', async () => {
    const { target, jar, state } = await pick({});
    expect(target.searchParams.get('access_type')).toBe('offline');
    answer({ access_token: 'at', expires_in: 1, refresh_token: 'rt', scope: DRIVE_SCOPE });
    const response = await send(
      `/api/auth/callback?state=${state}&picked_file_ids=1a&code=abc`,
      jar,
    );
    expect(response.headers.get('location')).toBe('/app?drive=picked#files=1a');
    expect(Object.keys(cookies(response, jar))).toEqual(['notesync_session']);
  });

  test.each([
    ['the user turned back', 'error=access_denied', 'unpicked'],
    ['the user picked nothing', 'code=abc', 'no-files'],
    ['the list is empty', 'code=abc&picked_file_ids=', 'no-files'],
    ['there is anything but IDs', 'code=abc&picked_file_ids=%3Cscript%3E', 'no-files'],
    ['Google reports something else', 'error=server_error', 'failed'],
  ])('tells the app when %s', async (_what, query, result) => {
    const before = (await signIn()).jar;
    const { jar, state } = await pick(before);
    answer({ access_token: 'at-2', expires_in: 3599, scope: DRIVE_SCOPE });
    const response = await send(`/api/auth/callback?state=${state}&${query}`, jar);
    expect(response.headers.get('location')).toBe(`/app?drive=${result}`);
    expect(cookies(response, jar)).toEqual(before);
  });

  test('takes no files from a link that somebody else has made', async () => {
    const { jar } = await signIn();
    const response = await send('/api/auth/callback?state=pick-1&picked_file_ids=1a&code=a', jar);
    expect(response.headers.get('location')).toBe('/app?drive=expired');
  });
});

describe('access tokens', () => {
  test('are handed out for the session and never cached', async () => {
    const { jar } = await signIn();
    answer({ access_token: 'at-2', expires_in: 3599, scope: DRIVE_SCOPE });
    const response = await post('/api/auth/token', jar);
    expect(await response.json()).toEqual({ accessToken: 'at-2', expiresIn: 3599 });
    expect(lastForm()).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(cookies(response))).toEqual(['notesync_session']);
  });

  test('renew the cookie, and keep the newest refresh token', async () => {
    const { jar } = await signIn();
    answer({ access_token: 'at-2', expires_in: 3599, refresh_token: 'rt-2', scope: DRIVE_SCOPE });
    const renewed = cookies(await post('/api/auth/token', jar), jar);
    expect(renewed.notesync_session).not.toBe(jar.notesync_session);
    answer({ access_token: 'at-3', expires_in: 3599, scope: DRIVE_SCOPE });
    await post('/api/auth/token', renewed);
    expect(lastForm()).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-2' });
  });

  test('end with the grant', async () => {
    const { jar } = await signIn();
    answer(
      { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
      400,
    );
    const response = await post('/api/auth/token', jar);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'signed_out' });
    expect(cookies(response, jar)).toEqual({});
  });

  test('survive a Google outage', async () => {
    const { jar } = await signIn();
    google.mockRejectedValueOnce(new TypeError('fetch failed'));
    const response = await post('/api/auth/token', jar);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'google_unavailable' });
    expect(cookies(response, jar)).toEqual(jar);
  });

  test('are refused without a valid session', async () => {
    const response = await post('/api/auth/token');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'signed_out' });
    expect((await post('/api/auth/token', { notesync_session: 'tampered' })).status).toBe(401);
    expect(google).not.toHaveBeenCalled();
  });

  test('are refused to other sites', async () => {
    const { jar } = await signIn();
    google.mockClear();
    const response = await post('/api/auth/token', jar, { 'Sec-Fetch-Site': 'cross-site' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'cross_site' });
    expect(google).not.toHaveBeenCalled();
  });

  test.each(['same-origin', undefined])('are not refused for %s', async (site) => {
    const { jar } = await signIn();
    answer({ access_token: 'at-2', expires_in: 1, scope: DRIVE_SCOPE });
    const headers: Record<string, string> = site ? { 'Sec-Fetch-Site': site } : {};
    expect((await post('/api/auth/token', jar, headers)).status).toBe(200);
  });

  test('stop after signing out, without revoking other devices', async () => {
    const { jar } = await signIn();
    google.mockClear();
    const response = await post('/api/auth/logout', jar);
    expect(response.status).toBe(204);
    expect(cookies(response, jar)).toEqual({});
    expect(google).not.toHaveBeenCalled();
  });

  test('cannot be asked to sign out by other sites', async () => {
    const response = await post('/api/auth/logout', {}, { 'Sec-Fetch-Site': 'same-site' });
    expect(response.status).toBe(403);
  });
});

describe('the session endpoint', () => {
  test('tells the app what it needs, in the shape of the server', async () => {
    const { jar } = await signIn();
    const response = await send('/api/auth/session', jar);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      configured: true,
      connected: true,
      redirectUri: `${ORIGIN}/api/auth/callback`,
      hasSite: false,
      announcement: null,
    });
    expect(await (await send('/api/auth/session')).json()).toMatchObject({ connected: false });
  });

  test('shows the announcement without the blanks around it', async () => {
    const response = await send('/api/auth/session', {}, {}, { ...env, ANNOUNCEMENT: '  Hi  ' });
    expect(await response.json()).toMatchObject({ announcement: 'Hi' });
    const blank = await send('/api/auth/session', {}, {}, { ...env, ANNOUNCEMENT: '  ' });
    expect(await blank.json()).toMatchObject({ announcement: null });
  });

  test('does not accept a session that was sealed with another secret', async () => {
    const { jar } = await signIn();
    const other = await send('/api/auth/session', jar, {}, { ...env, SESSION_SECRET: 'another' });
    expect(await other.json()).toMatchObject({ connected: false });
  });

  test('uses SESSION_SECRET, if there is one', async () => {
    const withSecret = { ...env, SESSION_SECRET: 'a secret of its own' };
    const sealed = await new Sealer('a secret of its own').seal('rt-9');
    const session = { notesync_session: sealed };
    expect(await (await send('/api/auth/session', session, {}, withSecret)).json()).toMatchObject({
      connected: true,
    });
    expect(await (await send('/api/auth/session', session)).json()).toMatchObject({
      connected: false,
    });
  });

  test('reads the session that the client secret has sealed, by default', async () => {
    const sealed = await new Sealer('client-secret').seal('rt-9');
    const response = await send('/api/auth/session', { notesync_session: sealed });
    expect(await response.json()).toMatchObject({ connected: true });
  });
});

describe('the address', () => {
  const noUrl: Bindings = { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' };

  test('is that of the request unless PUBLIC_URL says otherwise', async () => {
    const response = await app.request('https://notesync.pages.dev/api/auth/session', {}, noUrl);
    expect(await response.json()).toMatchObject({
      redirectUri: 'https://notesync.pages.dev/api/auth/callback',
    });
    const set = await app.request(
      'https://notesync.pages.dev/api/auth/login',
      {},
      { ...noUrl, PUBLIC_URL: 'https://notes.example.org/' },
    );
    const target = new URL(set.headers.get('location') ?? '');
    expect(target.searchParams.get('redirect_uri')).toBe(
      'https://notes.example.org/api/auth/callback',
    );
  });

  test('is not taken from forwarding headers', async () => {
    const response = await app.request(
      'https://notesync.pages.dev/api/auth/session',
      { headers: { 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http' } },
      noUrl,
    );
    expect(await response.json()).toMatchObject({
      redirectUri: 'https://notesync.pages.dev/api/auth/callback',
    });
  });

  test('decides whether cookies are Secure', async () => {
    const response = await app.request('http://localhost:8788/api/auth/login', {}, noUrl);
    const cookie = response.headers.getSetCookie().join();
    expect(cookie).toContain('notesync_oauth_state=');
    expect(cookie).not.toMatch(/Secure/);
  });
});

describe('without Google credentials', () => {
  test('says so, along with the redirect URI to register', async () => {
    const response = await send('/api/auth/session', {}, {}, { PUBLIC_URL: ORIGIN });
    expect(await response.json()).toEqual({
      configured: false,
      connected: false,
      redirectUri: `${ORIGIN}/api/auth/callback`,
      hasSite: false,
      announcement: null,
    });
  });

  test.each(['login', 'pick'])('does not send anyone to Google (%s)', async (way) => {
    const response = await send(`/api/auth/${way}`, {}, {}, {});
    expect(response.headers.get('location')).toBe('/app?drive=failed');
  });

  test('answers a token request with 401', async () => {
    expect((await send('/api/auth/token', {}, { method: 'POST' }, {})).status).toBe(401);
  });

  test('says what is wrong if only half of the pair is set, and keeps /healthz up', async () => {
    const half = { GOOGLE_CLIENT_ID: 'client-id' };
    const response = await send('/api/auth/session', {}, {}, half);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: 'misconfigured',
      message: expect.stringContaining('GOOGLE_CLIENT_SECRET is missing'),
    });
    expect(logged).toHaveLength(1);
    expect((await send('/healthz', {}, {}, half)).status).toBe(200);
  });

  test('says what is wrong with PUBLIC_URL, and never repeats a secret', async () => {
    const bad = { ...env, PUBLIC_URL: 'https://notes.example.com/app' };
    const response = await send('/api/auth/session', {}, {}, bad);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).toMatch(/PUBLIC_URL must be an origin/);
    expect(logged.join()).not.toContain('client-secret');
  });
});

describe('everything else', () => {
  test('/healthz says ok', async () => {
    const response = await send('/healthz');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('nothing is for sale', async () => {
    const response = await send('/api/auth/plan');
    expect(await response.json()).toEqual({ offers: null, plan: null, isAdmin: false });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('/ leads to the app, and keeps the query', async () => {
    const response = await send('/?new');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/app?new');
    expect((await send('/')).headers.get('location')).toBe('/app');
  });

  test.each([
    ['GET', '/api/nothing'],
    ['GET', '/api/auth'],
    ['POST', '/api/auth/login'],
    ['GET', '/api/auth/token'],
    ['DELETE', '/api/auth/session'],
  ])('%s %s is a JSON 404', async (method, url) => {
    const response = await send(url, {}, { method });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('configuration', () => {
  test('ignores blank values and a trailing slash', () => {
    expect(
      readConfig({
        GOOGLE_CLIENT_ID: ' id ',
        GOOGLE_CLIENT_SECRET: ' secret ',
        PUBLIC_URL: ' https://notes.example.com/ ',
        SESSION_SECRET: ' ',
        ANNOUNCEMENT: '',
      }),
    ).toEqual({
      publicUrl: ORIGIN,
      google: { clientId: 'id', clientSecret: 'secret' },
      sessionSecret: null,
      announcement: null,
    });
  });

  test.each([
    ['PUBLIC_URL', 'notes.example.com', /not a valid URL/],
    ['PUBLIC_URL', 'ftp://notes.example.com', /must start with https/],
    ['PUBLIC_URL', 'https://notes.example.com/?a', /without a path/],
    ['GOOGLE_CLIENT_SECRET', '', /GOOGLE_CLIENT_SECRET is missing/],
  ])('refuses %s = "%s"', (name, value, message) => {
    expect(() => readConfig({ ...env, [name]: value })).toThrow(message);
    expect(() => readConfig({ ...env, [name]: value })).toThrow(ConfigError);
  });

  test('reads what server/config.ts reads', () => {
    const settings = { ...env, SESSION_SECRET: 's', ANNOUNCEMENT: 'Hi' };
    const node = loadConfig(settings);
    expect(readConfig(settings)).toEqual({
      publicUrl: node.publicUrl,
      google: node.google,
      sessionSecret: node.sessionSecret,
      announcement: node.announcement,
    });
  });
});

describe('Sealer', () => {
  test('opens only what was sealed with the same secret', async () => {
    const sealer = new Sealer('secret');
    const sealed = await sealer.seal('refresh token ✓');
    expect(sealed).toMatch(/^[\w-]+$/);
    expect(sealed).not.toContain('refresh');
    expect(await sealer.open(sealed)).toBe('refresh token ✓');
    expect(await new Sealer('secret').open(sealed)).toBe('refresh token ✓');
    expect(await new Sealer('other').open(sealed)).toBeNull();
  });

  test('seals the empty string, and differently every time', async () => {
    const sealer = new Sealer('secret');
    const [one, two] = [await sealer.seal(''), await sealer.seal('')];
    expect(one).not.toBe(two);
    expect(await sealer.open(one)).toBeNull();
  });

  test('rejects anything that was changed', async () => {
    const sealer = new Sealer('secret');
    const sealed = await sealer.seal('refresh token');
    const raw = Buffer.from(sealed, 'base64url');
    // The IV, the tag, and the encrypted text.
    for (const position of [0, 12, 28, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[position] = (copy[position] ?? 0) ^ 1;
      expect(await sealer.open(copy.toString('base64url'))).toBeNull();
    }
    expect(await sealer.open(raw.subarray(0, raw.length - 1).toString('base64url'))).toBeNull();
    expect(await sealer.open(`${sealed}AA`)).toBeNull();
  });

  test.each(['', 'short', '!!!not base64!!!', 'AAAA', 'a'.repeat(200)])(
    'rejects "%s"',
    async (text) => {
      expect(await new Sealer('secret').open(text)).toBeNull();
    },
  );

  test('seals the same way as the Node version, so that both open each other', async () => {
    const workers = new Sealer('secret');
    const node = new NodeSealer('secret');
    expect(node.open(await workers.seal('from workers'))).toBe('from workers');
    expect(await workers.open(node.seal('from node'))).toBe('from node');
  });
});

describe('the files for Cloudflare', () => {
  let folder: string;
  let site: ReturnType<typeof createApp>;

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'notesync-cloudflare-'));
    await mkdir(path.join(folder, 'client'));
    await writeFile(path.join(folder, 'client', 'index.html'), '<div id="root"></div>');
    site = createApp({
      config: loadConfig(env),
      clientDir: path.join(folder, 'client'),
      log: () => {},
    });
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  /** What a header block of the _headers file says. */
  function block(address: string): Record<string, string> {
    const lines = headersFile.split('\n');
    const start = lines.indexOf(address);
    expect(start).toBeGreaterThanOrEqual(0);
    const values: Record<string, string> = {};
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith('  ')) break;
      const [name = '', ...value] = line.trim().split(': ');
      if (!name.startsWith('!')) values[name] = value.join(': ');
    }
    return values;
  }

  test('have the policy and the headers of the server', async () => {
    for (const [address, route] of [
      ['/*', '/app'],
      ['/demo', '/demo'],
    ] as const) {
      const header = (await site.request(route)).headers;
      const mine = block(address);
      expect(mine['Content-Security-Policy']).toBe(header.get('content-security-policy'));
      for (const name of ['X-Content-Type-Options', 'Referrer-Policy', 'Cache-Control']) {
        if (address === '/*') expect(mine[name]).toBe(header.get(name));
      }
    }
  });

  test('cache files under /assets forever, and replace the other rule to do so', () => {
    expect(block('/assets/*')).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    expect(headersFile).toMatch(/\/assets\/\*\n {2}! Cache-Control\n/);
  });

  test('only the app is allowed in a frame, and only by itself', () => {
    expect(block('/*')['Content-Security-Policy']).toMatch(/frame-ancestors 'none'$/);
    expect(block('/demo')['Content-Security-Policy']).toMatch(/frame-ancestors 'self'$/);
  });

  test('run Functions only where there is a Function', async () => {
    const routes = JSON.parse(routesFile);
    expect(routes).toEqual({ version: 1, include: ['/', '/api/*', '/healthz'], exclude: [] });
    // Each of them is a file in functions/.
    for (const file of ['index.ts', 'healthz.ts', 'api/[[path]].ts']) {
      expect(await readFile(path.join('functions', file), 'utf8')).toContain('onRequest');
    }
  });
});

describe('the container', () => {
  test('gets nothing of this: it copies server/, dist/ and the packages only', async () => {
    const dockerfile = await readFile('Dockerfile', 'utf8');
    const copies = dockerfile
      .split('\n')
      .filter((line) => /^COPY /.test(line))
      .map((line) => line.replace(/^COPY (--from=\w+ )?/, '').trim());
    const last = dockerfile.slice(dockerfile.lastIndexOf('FROM '));
    const finalCopies = last
      .split('\n')
      .filter((line) => /^COPY /.test(line))
      .map((line) => line.replace(/^COPY (--from=\w+ )?/, '').trim());
    expect(copies.length).toBeGreaterThan(0);
    expect(finalCopies).toEqual([
      'LICENSE package.json ./',
      'server ./server',
      '/app/node_modules ./node_modules',
      '/app/dist ./dist',
    ]);
    expect(dockerfile).not.toMatch(/functions|cloudflare/);
  });
});
