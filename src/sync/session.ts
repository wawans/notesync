import { DriveError, OfflineError, SignedOutError, type TokenSource } from './drive.ts';

export interface Session {
  /** The server has Google credentials. */
  configured: boolean;
  /** This browser holds a session cookie. */
  connected: boolean;
  /** What to register in the Google Cloud console. */
  redirectUri: string;
}

async function call(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (cause) {
    throw new OfflineError('The NoteSync server is out of reach', { cause });
  }
}

export async function fetchSession(): Promise<Session> {
  const response = await call('/api/auth/session');
  if (response.ok && response.headers.get('content-type')?.includes('json')) {
    return (await response.json()) as Session;
  }
  // The files are served by a plain web server, or a proxy answered in place of ours.
  if (response.status >= 500) throw new OfflineError('The NoteSync server is out of reach');
  return { configured: false, connected: false, redirectUri: '' };
}

export async function endSession(): Promise<void> {
  await call('/api/auth/logout', { method: 'POST' });
}

const PLACE_KEY = 'notesync:place-before-sign-in';

/** Leaves the app for a page of Google. The server brings the user back. */
function leaveFor(path: string): void {
  window.sessionStorage.setItem(PLACE_KEY, window.location.hash);
  window.location.assign(path);
}

export const startSignIn = (): void => leaveFor('/api/auth/login');

/** Google shows what is in the Drive, and comes back with the files that the user has picked. */
export function startPicking(email: string | null): void {
  leaveFor(`/api/auth/pick${email ? `?account=${encodeURIComponent(email)}` : ''}`);
}

/** The end of the address, with the note that was open. It doesn't make the trip to Google. */
export function placeBeforeSignIn(): string {
  const place = window.sessionStorage.getItem(PLACE_KEY) ?? '';
  window.sessionStorage.removeItem(PLACE_KEY);
  return place;
}

/** Access tokens last an hour. The server trades the session cookie for new ones. */
export class ServerTokens implements TokenSource {
  #current: { token: string; expiresAt: number } | null = null;
  #pending: Promise<string> | null = null;

  async get(): Promise<string> {
    if (this.#current && this.#current.expiresAt > Date.now() + 60_000) return this.#current.token;
    this.#pending ??= this.#request().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  invalidate(token = this.#current?.token): void {
    if (this.#current?.token === token) this.#current = null;
  }

  async #request(): Promise<string> {
    const response = await call('/api/auth/token', { method: 'POST' });
    if (response.status === 401) throw new SignedOutError('The Google session has ended');
    if (!response.ok) {
      throw new DriveError(response.status, '', 'The server could not renew the Google session');
    }
    const { accessToken, expiresIn } = (await response.json()) as {
      accessToken: string;
      expiresIn: number;
    };
    this.#current = { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 };
    return accessToken;
  }
}
