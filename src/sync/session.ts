import type { OfferName, Offers, PlanAnswer, PriceSettings } from '../../server/offers.ts';
import { DriveError, OfflineError, SignedOutError, type TokenSource } from './drive.ts';

export interface Session {
  /** The server has Google credentials. */
  configured: boolean;
  /** This browser holds a session cookie. */
  connected: boolean;
  /** What to register in the Google Cloud console. */
  redirectUri: string;
  /** There are public pages with a privacy policy and terms. */
  hasSite?: boolean;
  /** What whoever runs the server wants everyone to know. */
  announcement?: string | null;
}

async function call(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (cause) {
    throw new OfflineError('The NoteSync server is out of reach', { cause });
  }
}

/** What the server has to say, or null if there are only the files of the app on a plain web server. */
async function ask<T>(url: string): Promise<T | null> {
  const response = await call(url);
  if (response.ok && response.headers.get('content-type')?.includes('json')) {
    return (await response.json()) as T;
  }
  // Something is wrong with the server, or a proxy answered in place of ours.
  if (response.status >= 500) throw new OfflineError('The NoteSync server is out of reach');
  return null;
}

export const fetchSession = async (): Promise<Session> =>
  (await ask('/api/auth/session')) ?? { configured: false, connected: false, redirectUri: '' };

/** What is for sale, and what the connected account has bought. */
export const fetchPlan = async (): Promise<PlanAnswer> =>
  (await ask('/api/auth/plan')) ?? { offers: null, plan: null, isAdmin: false };

/** The server did not do what someone wanted. */
export class RequestError extends Error {
  /** One word for the program, such as "has_plan". */
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

async function request<T>(method: string, url: string, body?: object): Promise<T> {
  const response = await call(url, {
    method,
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const answer = (await response.json().catch(() => ({}))) as Record<string, string>;
  if (!response.ok) throw new RequestError(answer.error ?? '', answer.message ?? '');
  return answer as T;
}

/** Returns the address of the page where someone can pay. */
export const createCheckout = async (offer: OfferName): Promise<string> =>
  (await request<{ url: string }>('POST', '/api/auth/checkout', { offer })).url;

/** Returns the address of the page with someone's invoices, where they can also cancel. */
export const createPortal = async (): Promise<string> =>
  (await request<{ url: string }>('POST', '/api/auth/portal')).url;

export const fetchPrices = (): Promise<PriceSettings> => request('GET', '/api/auth/prices');

export const savePrices = (offers: Offers): Promise<PriceSettings> =>
  request('PUT', '/api/auth/prices', offers);

export async function endSession(): Promise<void> {
  await call('/api/auth/logout', { method: 'POST' });
}

const PLACE_KEY = 'notesync:place-before-leaving';

/** Leaves the app for a page of Google or Polar. From there, people are brought back. */
export function leaveFor(address: string): void {
  window.sessionStorage.setItem(PLACE_KEY, window.location.hash);
  window.location.assign(address);
}

export const startSignIn = (): void => leaveFor('/api/auth/login');

/** Google shows what is in the Drive, and comes back with the files that the user has picked. */
export function startPicking(email: string | null): void {
  leaveFor(`/api/auth/pick${email ? `?account=${encodeURIComponent(email)}` : ''}`);
}

/** The end of the address, with the note that was open. It doesn't make the trip. */
export function placeBeforeLeaving(): string {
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
