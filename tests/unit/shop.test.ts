import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  centsIn,
  findMistake,
  formatPrice,
  type PlanAnswer,
  type PriceSettings,
} from '../../server/offers.ts';
import { ORIGIN, type Person, PRICES, ShopWorld } from '../support/shop.ts';

let world: ShopWorld;

beforeEach(() => {
  world = new ShopWorld();
});

const planOf = async (who: Person | 'nobody' | 'expired') =>
  (await (await world.ask(who, 'GET', '/plan')).json()) as PlanAnswer;
const products = () => [...world.polar.products.values()];
const product = (offer: string) => {
  const found = products().filter(({ metadata }) => metadata.offer === offer);
  expect(found).toHaveLength(1);
  // biome-ignore lint/style/noNonNullAssertion: that is what the line above is about
  return found[0]!;
};
const currentPrices = (offer: string) =>
  product(offer).prices.map(
    ({ price_amount, price_currency }) => `${price_amount} ${price_currency}`,
  );

describe('prices', () => {
  test('are up to the admin, and nothing has a price before', async () => {
    expect(await planOf('ada')).toEqual({ offers: null, plan: { type: 'free' }, isAdmin: false });
    expect(await planOf('boss')).toMatchObject({ offers: null, isAdmin: true });
    expect(await (await world.ask('boss', 'GET', '/prices')).json()).toEqual({
      offers: { currency: 'usd', freeNotes: 50, yearly: null, once: null },
      isSaved: false,
      isTest: true,
      canSell: true,
    } satisfies PriceSettings);
    expect(world.log.join()).toContain('Nothing is for sale yet');
  });

  test('are valid for everyone as soon as the admin has saved them', async () => {
    const offers = { currency: 'eur', freeNotes: 80, yearly: 24.5, once: 60 };
    const response = await world.setPrices(offers);
    expect(await response.json()).toMatchObject({ offers, isSaved: true });
    expect((await planOf('nobody')).offers).toEqual(offers);
    expect((await planOf('ada')).offers).toEqual(offers);
    expect(await (await world.app.request('/')).text()).toContain('€24.50 a year, or €60 once');

    expect(product('yearly')).toMatchObject({ isRecurring: true, metadata: { free_notes: 80 } });
    expect(product('once')).toMatchObject({ isRecurring: false, metadata: { free_notes: 80 } });
    expect(currentPrices('yearly')).toEqual(['2450 eur']);
    expect(world.polar.organization.default_presentment_currency).toBe('eur');
  });

  test('are not visible in the shop of Polar, which knows nothing about accounts', async () => {
    await world.setPrices();
    const created = world.polar.requests.filter(({ method, path }) =>
      `${method} ${path}`.startsWith('POST /products'),
    );
    expect(created.map(({ body }) => body)).toMatchObject([
      { visibility: 'private', recurring_interval: 'year' },
      { visibility: 'private' },
    ]);
  });

  test('can be changed as often as the admin likes', async () => {
    await world.setPrices();
    await world.setPrices({ yearly: 25 });
    expect(currentPrices('yearly')).toEqual(['2500 usd']);
    expect(currentPrices('once')).toEqual(['3900 usd']);
    await world.setPrices({ freeNotes: 20 });
    expect((await planOf('ada')).offers).toEqual({ ...PRICES, freeNotes: 20 });
  });

  test('stay the same ones in Polar when only something else changes', async () => {
    await world.setPrices();
    const [before] = product('once').prices;
    await world.setPrices({ yearly: 25, freeNotes: 20 });
    expect(product('once').prices).toEqual([before]);
  });

  test('change together, or not at all', async () => {
    await world.setPrices();
    const refused = await world.setPrices({ freeNotes: 10, yearly: 25, once: 5_000_000 });
    expect(await refused.json()).toMatchObject({ message: 'Amount must be at most $999,999.99.' });
    expect(currentPrices('yearly')).toEqual(['1900 usd']);
    expect(currentPrices('once')).toEqual(['3900 usd']);
    expect((await planOf('ada')).offers).toEqual(PRICES);

    // The same goes for the first time, when there is nothing to go back to.
    world = new ShopWorld();
    await world.setPrices({ once: 5_000_000 });
    expect((await planOf('ada')).offers).toBeNull();
    expect(product('yearly').is_archived).toBe(true);
  });

  test('without a number take an offer out of the shop, until it gets one again', async () => {
    await world.setPrices();
    await world.setPrices({ yearly: null });
    expect(product('yearly').is_archived).toBe(true);
    expect((await planOf('ada')).offers).toEqual({ ...PRICES, yearly: null });
    expect((await world.ask('ada', 'POST', '/checkout', { offer: 'yearly' })).status).toBe(409);
    await world.setPrices({ yearly: 15 });
    expect(product('yearly').is_archived).toBe(false);
    expect((await planOf('ada')).offers?.yearly).toBe(15);
  });

  test('that are all empty make everything free', async () => {
    await world.setPrices();
    await world.setPrices({ yearly: null, once: null, freeNotes: 5 });
    expect((await planOf('ada')).offers).toBeNull();
    // The admin still finds the number that was saved last.
    const settings = (await (await world.ask('boss', 'GET', '/prices')).json()) as PriceSettings;
    expect(settings).toMatchObject({ isSaved: true, offers: { freeNotes: 5, yearly: null } });
  });

  test('can move to another currency', async () => {
    await world.setPrices();
    await world.setPrices({ currency: 'jpy', yearly: 2900, once: null });
    expect(currentPrices('yearly')).toEqual(['2900 jpy']);
    expect((await planOf('ada')).offers).toMatchObject({ currency: 'jpy', yearly: 2900 });
    await world.setPrices({ currency: 'usd', yearly: 19, once: 39 });
    expect((await planOf('ada')).offers).toEqual(PRICES);
    // Prices in the other currency would still be shown to people in Japan.
    expect(currentPrices('yearly')).toEqual(['1900 usd']);
    expect(currentPrices('once')).toEqual(['3900 usd']);
  });

  test('can move to a currency only together with everything else that is sold there', async () => {
    await world.setPrices();
    const prices = [{ amount_type: 'fixed', price_amount: 500, price_currency: 'usd' }] as const;
    await world.polar.fetch('https://api.polar.sh/v1/products/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${world.polar.token}`, 'Polar-Version': '2026-10' },
      body: JSON.stringify({ name: 'A mug', metadata: {}, prices }),
    });
    const refused = await world.setPrices({ currency: 'eur' });
    expect(await refused.json()).toMatchObject({
      message: 'You sell “A mug” with Polar as well. Give it a price in EUR there first.',
    });
    expect((await planOf('ada')).offers).toEqual(PRICES);
    expect(currentPrices('yearly')).toEqual(['1900 usd']);
  });

  test('are not for anybody else to change', async () => {
    for (const [who, status, error] of [
      ['ada', 403, 'not_admin'],
      ['nobody', 401, 'signed_out'],
      ['expired', 401, 'signed_out'],
    ] as const) {
      for (const [method, body] of [['GET'], ['PUT', PRICES]] as const) {
        const response = await world.ask(who, method, '/prices', body);
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ error });
      }
    }
    const foreign = { 'Sec-Fetch-Site': 'cross-site' };
    expect((await world.ask('boss', 'PUT', '/prices', PRICES, foreign)).status).toBe(403);
    expect(products()).toEqual([]);
  });

  test('with a mistake are refused, in words for the admin', async () => {
    const refused = async (offers: object) => {
      const response = await world.setPrices(offers);
      expect(response.status).toBe(400);
      return ((await response.json()) as { message: string }).message;
    };
    expect(await refused({ yearly: -3 })).toBe('A price has to be more than zero.');
    expect(await refused({ yearly: 'a lot' })).toBe('A price has to be more than zero.');
    expect(await refused({ freeNotes: 0 })).toContain('at least 1');
    expect(await refused({ currency: 'dollars' })).toContain('three letters');
    expect(products()).toEqual([]);

    // Polar has rules of its own.
    for (const [offers, message] of [
      [{ yearly: 0.2 }, 'Amount must be at least $0.50.'],
      [{ currency: 'xxx' }, 'Polar does not know “xxx”.'],
    ] as const) {
      const response = await world.setPrices(offers);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'unavailable', message });
    }
  });

  test('stay as they are when Polar does not answer', async () => {
    vi.useFakeTimers();
    try {
      await world.setPrices();
      world.polar.isDown = true;
      vi.advanceTimersByTime(60 * 60_000);
      expect((await planOf('nobody')).offers).toEqual(PRICES);
      await vi.waitFor(() => expect(world.log.join()).toContain('could not be renewed'));
      expect(await (await world.app.request('/')).text()).toContain('$19 a year, or $39 once');
    } finally {
      vi.useRealTimers();
    }
  });

  test('come from memory for a few minutes, and then from Polar again', async () => {
    vi.useFakeTimers();
    try {
      await world.setPrices();
      const before = world.polar.requests.length;
      for (let i = 0; i < 10; i++) await planOf('nobody');
      expect(world.polar.requests).toHaveLength(before);
      // Someone has changed them on Polar's own pages.
      for (const each of product('yearly').prices) each.price_amount = 2100;
      vi.advanceTimersByTime(6 * 60_000);
      await planOf('nobody');
      await vi.waitFor(async () => expect((await planOf('nobody')).offers?.yearly).toBe(21));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('buying', () => {
  beforeEach(() => world.setPrices());

  test('happens at Polar, which learns no more than it needs', async () => {
    const from = { 'X-Forwarded-For': '203.0.113.7, 10.0.0.1' };
    const response = await world.ask('ada', 'POST', '/checkout', { offer: 'once' }, from);
    const { url } = (await response.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/sandbox\.polar\.sh\/checkout\//);
    const [checkout] = world.polar.checkouts.values();
    expect(checkout).toEqual({
      products: [product('once').id],
      customer_email: 'ada@example.com',
      customer_ip_address: '203.0.113.7',
      metadata: { notesync_account: expect.stringMatching(/^[0-9a-f]{64}$/) },
      success_url: `${ORIGIN}/app?plan=bought`,
      return_url: `${ORIGIN}/app?plan=back`,
    });
  });

  test.each(['10.1.2.3', '192.168.0.9', '::ffff:172.20.0.1', 'fd00::1', 'unknown', ''])(
    'keeps an address to itself that says nothing about the country: %j',
    async (ip) => {
      await world.ask('ada', 'POST', '/checkout', { offer: 'once' }, { 'X-Forwarded-For': ip });
      const [checkout] = world.polar.checkouts.values();
      expect(checkout).not.toHaveProperty('customer_ip_address');
    },
  );

  test('gives the account a plan', async () => {
    expect((await planOf('ada')).plan).toEqual({ type: 'free' });
    expect(await world.buy('ada', 'once')).toBe(`${ORIGIN}/app?plan=bought`);
    await world.buy('bob', 'yearly');
    expect((await planOf('ada')).plan).toEqual({ type: 'once' });
    expect((await planOf('bob')).plan).toEqual({
      type: 'yearly',
      until: world.polar.subscriptions[0]?.current_period_end,
      isEnding: false,
      isPastDue: false,
    });
    expect((await planOf('boss')).plan).toEqual({ type: 'free' });
    expect((await planOf('nobody')).plan).toBeNull();
    expect((await planOf('expired')).plan).toBeNull();
  });

  test('is for the account and not for its address', async () => {
    await world.buy('ada', 'once');
    world.people.ada.emailAddress = 'ada@new.example.com';
    world.people.bob.emailAddress = 'ada@example.com';
    expect((await planOf('ada')).plan).toEqual({ type: 'once' });
    expect((await planOf('bob')).plan).toEqual({ type: 'free' });
  });

  test('is not possible twice', async () => {
    await world.buy('ada', 'yearly');
    const response = await world.ask('ada', 'POST', '/checkout', { offer: 'once' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'has_plan' });
  });

  test('needs an account, and something that is for sale', async () => {
    const buy = async (who: 'ada' | 'nobody', offer: string) => {
      const response = await world.ask(who, 'POST', '/checkout', { offer });
      return [response.status, ((await response.json()) as { error: string }).error];
    };
    expect(await buy('nobody', 'once')).toEqual([401, 'signed_out']);
    expect(await buy('ada', 'everything')).toEqual([400, 'unknown_offer']);
    await world.setPrices({ once: null });
    expect(await buy('ada', 'once')).toEqual([409, 'not_for_sale']);
    expect(world.polar.checkouts.size).toBe(0);
  });

  test('ends when the money goes back or the subscription is over', async () => {
    await world.buy('ada', 'once');
    await world.buy('bob', 'yearly');
    const [order] = world.polar.orders;
    const [subscription] = world.polar.subscriptions;
    if (!order || !subscription) throw new Error('Nothing was bought');

    order.status = 'refunded';
    expect((await planOf('ada')).plan).toEqual({ type: 'free' });

    subscription.status = 'past_due';
    expect((await planOf('bob')).plan).toMatchObject({ type: 'yearly', isPastDue: true });
    subscription.status = 'active';
    subscription.cancel_at_period_end = true;
    subscription.ends_at = '2027-12-26T00:00:00Z';
    expect((await planOf('bob')).plan).toEqual({
      type: 'yearly',
      until: '2027-12-26T00:00:00Z',
      isEnding: true,
      isPastDue: false,
    });
    subscription.status = 'canceled';
    expect((await planOf('bob')).plan).toEqual({ type: 'free' });
  });

  test('stays valid when the offer is gone or costs more', async () => {
    await world.buy('ada', 'yearly');
    await world.setPrices({ yearly: null, once: 99 });
    expect((await planOf('ada')).plan).toMatchObject({ type: 'yearly' });
  });

  test('comes with a page for the invoices', async () => {
    const response = await world.ask('ada', 'POST', '/portal');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'nothing_bought' });
    await world.buy('ada', 'yearly');
    expect(await (await world.ask('ada', 'POST', '/portal')).json()).toEqual({
      url: expect.stringMatching(/^https:\/\/sandbox\.polar\.sh\/portal\/customer/),
    });
  });

  test('says nothing about what went wrong at Polar', async () => {
    world.polar.isDown = true;
    for (const [method, path] of [
      ['GET', '/plan'],
      ['POST', '/portal'],
    ] as const) {
      const response = await world.ask('ada', method, path);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'unavailable' });
    }
    expect(world.log.join()).toContain('GET /api/auth/plan failed: Polar can’t be reached');
  });
});

describe('a copy without a shop', () => {
  test('has no limit, and never talks to Polar', async () => {
    world = new ShopWorld({ POLAR_TOKEN: '', ADMIN_EMAIL: '' });
    const nothing = { offers: null, plan: null, isAdmin: false };
    expect(await planOf('boss')).toEqual(nothing);
    expect(await planOf('nobody')).toEqual(nothing);
    for (const path of ['/checkout', '/portal', '/prices']) {
      expect((await world.ask('boss', 'POST', path)).status).toBe(404);
    }
    expect(world.polar.requests).toEqual([]);
  });
});

describe('a token that Polar does not know', () => {
  test('is named in the log and in the settings of the admin', async () => {
    world = new ShopWorld({ POLAR_TOKEN: 'wrong' });
    await vi.waitFor(() => expect(world.log.join()).toContain('POLAR_TOKEN'));
    expect(await (await world.ask('boss', 'GET', '/prices')).json()).toMatchObject({
      message: 'Polar does not accept the token in POLAR_TOKEN.',
    });
    expect((await world.ask('nobody', 'GET', '/plan')).status).toBe(502);
    const page = await world.app.request('/');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('The prices can’t be shown right now');
  });
});

describe('a Polar that gets too many requests', () => {
  test('changes nothing for people, and the admin reads what to do', async () => {
    await world.setPrices();
    world.polar.isBusy = true;
    expect(await (await world.setPrices({ yearly: 25 })).json()).toMatchObject({
      message: 'Polar has no time right now. Please try again in a minute.',
    });
    expect((await planOf('nobody')).offers).toEqual(PRICES);
    world.polar.isBusy = false;
    await world.setPrices({ yearly: 25 });
    expect((await planOf('ada')).offers?.yearly).toBe(25);
  });
});

describe('amounts', () => {
  test('are written the way people are used to', () => {
    expect(formatPrice(19, 'usd')).toBe('$19');
    expect(formatPrice(19.5, 'usd')).toBe('$19.50');
    expect(formatPrice(2900, 'jpy')).toBe('¥2,900');
    expect(formatPrice(0, 'eur')).toBe('€0');
  });

  test('know which currencies have no cents', () => {
    expect(centsIn('usd')).toBe(100);
    expect(centsIn('jpy')).toBe(1);
    // Uganda has no cents either, but Polar counts in them.
    expect(centsIn('ugx')).toBe(100);
    expect(findMistake({ ...PRICES, yearly: 19.99 })).toBeNull();
    expect(findMistake({ ...PRICES, yearly: 19.999 })).toContain('two decimal places');
    expect(findMistake({ ...PRICES, currency: 'jpy', yearly: 2900.5 })).toContain('whole numbers');
  });

  test('can’t be misunderstood', () => {
    expect(findMistake(PRICES)).toBeNull();
    expect(findMistake({ ...PRICES, yearly: null, once: null })).toBeNull();
    expect(findMistake({ ...PRICES, yearly: Number.NaN })).not.toBeNull();
    expect(findMistake({ ...PRICES, freeNotes: 2.5 })).not.toBeNull();
    expect(findMistake({ ...PRICES, freeNotes: Number.NaN })).not.toBeNull();
  });
});
