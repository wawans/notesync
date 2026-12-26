import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { DRIVE_SCOPE } from '../../server/google.ts';
import type { Offers } from '../../server/offers.ts';
import { Sealer } from '../../server/seal.ts';
import { FakePolar } from './fake-polar.ts';

export const ORIGIN = 'https://notes.example.com';

/** The settings of a server that sells plans. */
export const SHOP_ENV = {
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  OPERATOR_NAME: 'Example Notes',
  OPERATOR_EMAIL: 'hello@example.com',
  POLAR_TOKEN: 'polar_oat_test',
  POLAR_SANDBOX: 'true',
  ADMIN_EMAIL: 'boss@example.com',
};

export const PRICES: Offers = { currency: 'usd', freeNotes: 50, yearly: 19, once: 39 };

/** The people who use it, by the name of their token. */
const PEOPLE = {
  boss: { permissionId: '1', emailAddress: 'Boss@example.com' },
  ada: { permissionId: '2', emailAddress: 'ada@example.com' },
  bob: { permissionId: '3', emailAddress: 'bob@example.com' },
};

export type Person = keyof typeof PEOPLE;

/** A server with everything around it, but without a network. */
export class ShopWorld {
  readonly polar = new FakePolar();
  readonly people = structuredClone(PEOPLE);
  readonly log: string[] = [];
  readonly app;

  constructor(env: Record<string, string> = {}) {
    this.app = createApp({
      config: loadConfig({ ...SHOP_ENV, PUBLIC_URL: ORIGIN, ...env }),
      readFrame: async () => '<title><!--head--></title><!--body-->',
      fetcher: this.#fetch as typeof fetch,
      log: (message) => this.log.push(message),
    });
  }

  readonly #fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (/(^|\.|-)api\.polar\.sh$/.test(url.hostname)) return this.polar.fetch(input, init);
    if (url.hostname === 'oauth2.googleapis.com') {
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? '';
      if (!(token in this.people))
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: token, expires_in: 3599, scope: DRIVE_SCOPE });
    }
    const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') as Person;
    return Response.json({ user: this.people[token] });
  };

  /** Sends a request to the API, as the browser of someone who has connected their Drive. */
  ask(
    who: Person | 'nobody' | 'expired',
    method: string,
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const cookie = `notesync_session=${new Sealer(SHOP_ENV.GOOGLE_CLIENT_SECRET).seal(who)}`;
    return Promise.resolve(
      this.app.request(`${ORIGIN}/api/auth${path}`, {
        method,
        headers: { ...(who !== 'nobody' && { Cookie: cookie }), ...headers },
        ...(body && { body: JSON.stringify(body) }),
      }),
    );
  }

  async setPrices(offers: Partial<Offers> = {}): Promise<Response> {
    return this.ask('boss', 'PUT', '/prices', { ...PRICES, ...offers });
  }

  /** Goes to the checkout and pays there. */
  async buy(who: Person, offer: 'yearly' | 'once'): Promise<string> {
    const answer = (await (await this.ask(who, 'POST', '/checkout', { offer })).json()) as {
      url: string;
    };
    return this.polar.pay(answer.url);
  }
}
