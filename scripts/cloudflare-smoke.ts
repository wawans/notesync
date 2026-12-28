/**
 * Asks a running copy of the Cloudflare version, and says what is wrong. It needs no Google
 * account: it never gets as far as a real sign-in. Use it on `wrangler pages dev dist` with
 * GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET set to anything, or on your pages.dev address:
 *
 *   node scripts/cloudflare-smoke.ts https://notesync.pages.dev
 */
import assert from 'node:assert/strict';

const base = new URL(process.argv[2] ?? 'http://localhost:8788');
const get = (path: string, init: RequestInit = {}) =>
  fetch(new URL(path, base), { redirect: 'manual', ...init });
let failed = 0;

async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok      ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAILED  ${name}\n        ${error instanceof Error ? error.message : error}`);
  }
}

/** The "name=value" pairs of a response, the way a browser sends them back. */
const jarOf = (response: Response, names: string[] = []): string =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0] ?? '')
    .filter((pair) => names.length === 0 || names.includes(pair.split('=')[0] ?? ''))
    .join('; ');

await check('/healthz answers ok', async () => {
  const response = await get('/healthz');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'ok');
});

await check('/ goes to /app and keeps the query', async () => {
  const response = await get('/?new');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/app?new');
});

for (const path of ['/app', '/app?drive=denied', '/demo']) {
  await check(`${path} is the app, with a strict policy`, async () => {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<div id="root">/);
    const policy = response.headers.get('content-security-policy') ?? '';
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, path === '/demo' ? /frame-ancestors 'self'$/ : /frame-ancestors 'none'$/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
  });
}

await check('files under /assets are cached forever, and nothing else', async () => {
  const page = await (await get('/app')).text();
  const asset = /\/assets\/[^"']+\.js/.exec(page)?.[0];
  assert.ok(asset, 'no script found in /app');
  const response = await get(asset);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
});

await check('/api/auth/session tells the app what to do', async () => {
  const response = await get('/api/auth/session');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.configured, true, 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set');
  assert.equal(body.connected, false);
  assert.equal(body.redirectUri, new URL('/api/auth/callback', base).href);
  assert.equal(body.hasSite, false);
});

await check(
  'login sends the user to Google, with a state that only this browser knows',
  async () => {
    const response = await get('/api/auth/login');
    assert.equal(response.status, 302);
    const target = new URL(response.headers.get('location') ?? '');
    assert.equal(target.origin + target.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(target.searchParams.get('redirect_uri'), new URL('/api/auth/callback', base).href);
    const cookie = response.headers
      .getSetCookie()
      .find((c) => c.startsWith('notesync_oauth_state='));
    assert.match(cookie ?? '', /HttpOnly/);
    assert.match(cookie ?? '', /Path=\/api\/auth/);
    assert.match(cookie ?? '', /SameSite=Lax/);

    // The cookie is sealed and opened by the Function: this proves WebCrypto does it right.
    const state = target.searchParams.get('state') ?? '';
    const cookies = jarOf(response);
    const denied = await get(`/api/auth/callback?error=access_denied&state=${state}`, {
      headers: { cookie: cookies },
    });
    assert.equal(denied.headers.get('location'), '/app?drive=denied');
    const forged = await get('/api/auth/callback?error=access_denied&state=forged', {
      headers: { cookie: cookies },
    });
    assert.equal(forged.headers.get('location'), '/app?drive=expired');
    const withoutCookie = await get(`/api/auth/callback?error=access_denied&state=${state}`);
    assert.equal(withoutCookie.headers.get('location'), '/app?drive=expired');
  },
);

await check('picking files starts with "pick-" and asks for one', async () => {
  const response = await get('/api/auth/pick');
  const target = new URL(response.headers.get('location') ?? '');
  assert.match(target.searchParams.get('state') ?? '', /^pick-/);
  assert.equal(target.searchParams.get('trigger_onepick'), 'true');
});

await check('a token is refused without a session, and the cookie is cleared', async () => {
  const response = await get('/api/auth/token', { method: 'POST' });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'signed_out' });
  assert.ok(response.headers.getSetCookie().some((c) => /^notesync_session=;/.test(c)));
});

await check('other sites may not post', async () => {
  const response = await get('/api/auth/logout', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'cross_site' });
});

await check('logout answers 204', async () => {
  assert.equal((await get('/api/auth/logout', { method: 'POST' })).status, 204);
});

await check('/api/auth/plan says that nothing is for sale', async () => {
  assert.deepEqual(await (await get('/api/auth/plan')).json(), {
    offers: null,
    plan: null,
    isAdmin: false,
  });
});

await check('other addresses below /api are JSON 404s', async () => {
  const response = await get('/api/nothing');
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'not_found' });
});

console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
