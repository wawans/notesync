const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ACCOUNT_URL =
  'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)';

/**
 * Per-file access: NoteSync can only see files it created or that the user has picked for it. This
 * is a non-sensitive scope, so a self-hosted OAuth client needs no Google security review. Asking
 * for this scope alone also keeps the consent screen a plain allow/deny without per-permission
 * checkboxes.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export interface TokenSet {
  accessToken: string;
  expiresIn: number;
  refreshToken: string | null;
  scopes: string[];
}

export interface Account {
  /** Stays the same for as long as the account exists. */
  id: string;
  /** Empty if Google does not tell, which it does not rule out. */
  email: string;
}

/** Google rejected the code or refresh token: the user has to go through consent again. */
export class GrantRejected extends Error {}

/** Anything else that went wrong while talking to Google. */
export class GoogleUnavailable extends Error {}

export function authorizationUrl(
  client: GoogleClient,
  redirectUri: string,
  state: string,
  more: Record<string, string> = {},
): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    state,
    access_type: 'offline',
    // Google only returns a refresh token on consent, and every device needs its own.
    prompt: 'consent',
    ...more,
  }).toString();
  return url.toString();
}

/** Has Google show what is in the Drive, and give access to the files that the user picks there. */
export function pickerUrl(
  client: GoogleClient,
  redirectUri: string,
  state: string,
  { account, hasSession }: { account?: string | undefined; hasSession: boolean },
): string {
  return authorizationUrl(client, redirectUri, state, {
    trigger_onepick: 'true',
    allow_multiple: 'true',
    // Access is given to the app, not to a token. Google keeps only 100 refresh tokens per person,
    // so another one for every pick would sign out the other devices sooner or later.
    ...(hasSession && { access_type: 'online' }),
    ...(account && { login_hint: account }),
  });
}

async function requestToken(
  fetcher: typeof fetch,
  client: GoogleClient,
  params: Record<string, string>,
): Promise<TokenSet> {
  let response: Response;
  let body: Record<string, unknown>;
  try {
    response = await fetcher(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        ...params,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    body = (await response.json()) as Record<string, unknown>;
  } catch (cause) {
    throw new GoogleUnavailable('Could not reach Google', { cause });
  }

  if (!response.ok) {
    const code = String(body.error ?? response.status);
    const detail = [code, body.error_description].filter(Boolean).join(': ');
    if (code === 'invalid_grant') throw new GrantRejected(detail);
    throw new GoogleUnavailable(`Google token request failed: ${detail}`);
  }

  return {
    accessToken: String(body.access_token),
    // An hour is what Google always gives.
    expiresIn: Number(body.expires_in) || 3600,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    scopes: String(body.scope ?? '').split(' '),
  };
}

export function exchangeCode(
  fetcher: typeof fetch,
  client: GoogleClient,
  code: string,
  redirectUri: string,
): Promise<TokenSet> {
  return requestToken(fetcher, client, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
}

export function refreshAccessToken(
  fetcher: typeof fetch,
  client: GoogleClient,
  refreshToken: string,
): Promise<TokenSet> {
  return requestToken(fetcher, client, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

/** Finds out whose Drive it is. Google tells this to everyone who may use the Drive at all. */
export async function fetchAccount(fetcher: typeof fetch, accessToken: string): Promise<Account> {
  let response: Response;
  try {
    response = await fetcher(ACCOUNT_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (cause) {
    throw new GoogleUnavailable('Could not reach Google', { cause });
  }
  if (!response.ok) throw new GoogleUnavailable(`Google Drive answered with ${response.status}`);
  const { user } = (await response.json()) as {
    user: { permissionId: string; emailAddress?: string };
  };
  return { id: user.permissionId, email: user.emailAddress ?? '' };
}
