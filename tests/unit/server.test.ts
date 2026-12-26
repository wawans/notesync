import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../server/app.ts';
import { ConfigError, loadConfig } from '../../server/config.ts';
import { DRIVE_SCOPE } from '../../server/google.ts';
import { Sealer } from '../../server/seal.ts';

const ORIGIN = 'https://notes.example.com';
const env = {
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

const app = createApp({ config: loadConfig(env), fetcher: google, log: () => {} });

/** Turns Set-Cookie headers into a jar, the way a browser would. */
function cookies(response: Response, jar: Record<string, string> = {}): Record<string, string> {
  const next = { ...jar };
  for (const header of response.headers.getSetCookie()) {
    const [pair = '', ...attributes] = header.split('; ');
    const [name = '', value = ''] = pair.split(/=(.*)/s);
    if (attributes.includes('Max-Age=0')) delete next[name];
    else next[name] = value;
  }
  return next;
}

const send = (url: string, jar: Record<string, string> = {}, init: RequestInit = {}) =>
  app.request(`${ORIGIN}${url}`, {
    ...init,
    headers: {
      ...init.headers,
      Cookie: Object.entries(jar)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
    },
  });

async function startLogin(url = '/api/auth/login', before: Record<string, string> = {}) {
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

beforeEach(() => google.mockReset());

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

  test('exchanges the code and keeps the refresh token out of reach of scripts', async () => {
    const { response, jar } = await signIn();
    expect(response.headers.get('location')).toBe('/app?drive=connected');
    expect(lastForm()).toMatchObject({
      grant_type: 'authorization_code',
      code: 'abc',
      redirect_uri: `${ORIGIN}/api/auth/callback`,
    });
    const cookie = response.headers
      .getSetCookie()
      .find((each) => each.startsWith('notesync_session'));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toContain('rt-1');
    expect(Object.keys(jar)).toEqual(['notesync_session']);
    expect(await (await send('/api/auth/session', jar)).json()).toEqual({
      configured: true,
      connected: true,
      redirectUri: `${ORIGIN}/api/auth/callback`,
      hasSite: false,
      announcement: null,
    });
  });

  test.each([
    [
      'a forged state',
      async (jar: Record<string, string>) => send('/api/auth/callback?code=abc&state=forged', jar),
    ],
    [
      'no state cookie',
      async (_: Record<string, string>, state: string) =>
        send(`/api/auth/callback?code=abc&state=${state}`),
    ],
    [
      'a missing state',
      async (jar: Record<string, string>) => send('/api/auth/callback?code=abc', jar),
    ],
  ])('refuses a callback with %s', async (_name, callback) => {
    const { jar, state } = await startLogin();
    const response = await callback(jar, state ?? '');
    expect(response.headers.get('location')).toBe('/app?drive=expired');
    expect(google).not.toHaveBeenCalled();
  });

  test('reports that the user said no', async () => {
    const { jar, state } = await startLogin();
    const response = await send(`/api/auth/callback?error=access_denied&state=${state}`, jar);
    expect(response.headers.get('location')).toBe('/app?drive=denied');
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
  });
});

describe('picking files', () => {
  const pick = (jar: Record<string, string>) =>
    startLogin('/api/auth/pick?account=me%2Bnotes%40example.com', jar);

  test('shows the files of the same account, without using up another refresh token', async () => {
    const { target } = await pick((await signIn()).jar);
    expect(target.origin + target.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      client_id: 'client-id',
      redirect_uri: `${ORIGIN}/api/auth/callback`,
      response_type: 'code',
      // Google does not show any files together with another scope.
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
      `/api/auth/callback?state=${state}&picked_file_ids=1aB-c%2C2d_E&code=abc&scope=${DRIVE_SCOPE}`,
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
  const post = (url: string, jar = {}, headers = {}) => send(url, jar, { method: 'POST', headers });

  test('are handed out for the session and never cached', async () => {
    const { jar } = await signIn();
    answer({ access_token: 'at-2', expires_in: 3599, scope: DRIVE_SCOPE });
    const response = await post('/api/auth/token', jar);
    expect(await response.json()).toEqual({ accessToken: 'at-2', expiresIn: 3599 });
    expect(lastForm()).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(cookies(response))).toEqual(['notesync_session']);
  });

  test('end with the grant', async () => {
    const { jar } = await signIn();
    answer(
      { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
      400,
    );
    const response = await post('/api/auth/token', jar);
    expect(response.status).toBe(401);
    expect(cookies(response, jar)).toEqual({});
  });

  test('survive a Google outage', async () => {
    const { jar } = await signIn();
    google.mockRejectedValueOnce(new TypeError('fetch failed'));
    const response = await post('/api/auth/token', jar);
    expect(response.status).toBe(502);
    expect(cookies(response, jar)).toEqual(jar);
  });

  test('are refused without a valid session', async () => {
    expect((await post('/api/auth/token')).status).toBe(401);
    expect((await post('/api/auth/token', { notesync_session: 'tampered' })).status).toBe(401);
    expect(google).not.toHaveBeenCalled();
  });

  test('are refused to other sites', async () => {
    const { jar } = await signIn();
    google.mockClear();
    const response = await post('/api/auth/token', jar, { 'Sec-Fetch-Site': 'cross-site' });
    expect(response.status).toBe(403);
    expect(google).not.toHaveBeenCalled();
  });

  test('stop after signing out, without revoking other devices', async () => {
    const { jar } = await signIn();
    google.mockClear();
    const response = await post('/api/auth/logout', jar);
    expect(response.status).toBe(204);
    expect(cookies(response, jar)).toEqual({});
    expect(google).not.toHaveBeenCalled();
  });
});

describe('without Google credentials', () => {
  const plain = createApp({ config: loadConfig({}), log: () => {} });

  test('says so, along with the redirect URI to register', async () => {
    const response = await plain.request('http://internal:8080/api/auth/session', {
      headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'notes.home.arpa' },
    });
    expect(await response.json()).toEqual({
      configured: false,
      connected: false,
      redirectUri: 'https://notes.home.arpa/api/auth/callback',
      hasSite: false,
      announcement: null,
    });
  });

  test.each(['login', 'pick'])('does not send anyone to Google (%s)', async (way) => {
    const response = await plain.request(`/api/auth/${way}`);
    expect(response.headers.get('location')).toBe('/app?drive=failed');
  });
});

describe('static files', () => {
  let site: ReturnType<typeof createApp>;
  let base: string;

  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'notesync-'));
    const dir = path.join(base, 'client');
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>NoteSync</title>');
    await writeFile(path.join(dir, 'assets/app-abc123.js'), 'console.log(1)');
    await writeFile(path.join(base, 'outside.txt'), 'secret');
    site = createApp({ config: loadConfig({}), clientDir: path.relative(process.cwd(), dir) });
  });

  afterAll(() => rm(base, { recursive: true }));

  test('come with a strict content security policy', async () => {
    const response = await site.request('/app');
    expect(await response.text()).toContain('NoteSync');
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("connect-src 'self' https://www.googleapis.com");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  test('can be shown inside of other pages only as a demo, and only on the same website', async () => {
    const demo = await site.request('/demo');
    expect(await demo.text()).toContain('NoteSync');
    expect(demo.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
  });

  test('are cached forever only when their name contains a hash', async () => {
    const asset = await site.request('/assets/app-abc123.js');
    expect(asset.headers.get('cache-control')).toContain('immutable');
    const missing = await site.request('/assets/gone.js');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-cache');
  });

  test('stay inside the client folder', async () => {
    for (const url of ['/../outside.txt', '/%2e%2e/outside.txt', '/assets/..%2f..%2foutside.txt']) {
      expect(await (await site.request(url)).text()).not.toContain('secret');
    }
  });

  test('do not shadow unknown API routes', async () => {
    expect((await site.request('/api/nope')).status).toBe(404);
    expect(await (await site.request('/healthz')).text()).toBe('ok');
  });
});

describe('configuration', () => {
  const site = { OPERATOR_NAME: 'Example', OPERATOR_EMAIL: 'hello@example.com' };
  const sales = { POLAR_TOKEN: 'polar_oat_1', ADMIN_EMAIL: 'boss@example.com' };
  const client = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };

  test.each<[Parameters<typeof loadConfig>[0], RegExp]>([
    [{ GOOGLE_CLIENT_ID: 'only-id' }, /GOOGLE_CLIENT_SECRET is missing/],
    [{ OPERATOR_NAME: 'Example' }, /OPERATOR_EMAIL is missing/],
    [{ ...site, OPERATOR_EMAIL: 'hello' }, /OPERATOR_EMAIL must be an e-mail address/],
    [{ ...client, ...site, POLAR_TOKEN: 'polar_oat_1' }, /ADMIN_EMAIL is missing/],
    [{ ...client, ...site, ...sales, ADMIN_EMAIL: 'me' }, /ADMIN_EMAIL must be an e-mail/],
    [{ ...client, ...site, ...sales, POLAR_SANDBOX: 'yes' }, /POLAR_SANDBOX must be true or false/],
    [{ ...site, ...sales }, /needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/],
    [{ ...client, ...sales }, /needs OPERATOR_NAME and OPERATOR_EMAIL/],
    [{ PORT: 'http' }, /PORT must be a number/],
    [{ PUBLIC_URL: 'notes.example.com' }, /not a valid URL/],
    [{ PUBLIC_URL: 'https://example.com/notes' }, /its own \(sub\)domain/],
  ])('explains what is wrong with %o', (bad, message) => {
    expect(() => loadConfig(bad)).toThrow(ConfigError);
    expect(() => loadConfig(bad)).toThrow(message);
  });

  test('ignores blank values and a trailing slash', () => {
    expect(loadConfig({ GOOGLE_CLIENT_ID: ' ', PUBLIC_URL: 'https://a.example/' })).toMatchObject({
      google: null,
      publicUrl: 'https://a.example',
      port: 8080,
      operator: null,
      sales: null,
    });
  });

  test('sells for real money unless told otherwise', () => {
    const env = { ...client, ...site, ...sales };
    expect(loadConfig(env).sales).toEqual({
      polarToken: 'polar_oat_1',
      adminEmail: 'boss@example.com',
      isTest: false,
    });
    expect(loadConfig({ ...env, POLAR_SANDBOX: 'true' }).sales?.isTest).toBe(true);
  });

  test('never repeats a secret in what it complains about', () => {
    for (const env of [{ POLAR_TOKEN: 'top-secret' }, { GOOGLE_CLIENT_SECRET: 'top-secret' }]) {
      expect(() => loadConfig(env)).toThrow(/^(?!.*top-secret)/);
    }
  });
});

describe('Sealer', () => {
  test('opens only what was sealed with the same secret', () => {
    const sealed = new Sealer('secret').seal('refresh token');
    expect(new Sealer('secret').open(sealed)).toBe('refresh token');
    expect(new Sealer('other').open(sealed)).toBeNull();
    const flipped = Buffer.from(sealed, 'base64url');
    flipped[flipped.length - 1] = (flipped.at(-1) ?? 0) ^ 1;
    expect(new Sealer('secret').open(flipped.toString('base64url'))).toBeNull();
    expect(new Sealer('secret').open('')).toBeNull();
  });
});
