import { randomUUID } from 'node:crypto';
import { CURRENCIES } from '../../server/offers.ts';
import type {
  NewCheckout,
  NewPrice,
  NewProduct,
  Order,
  Organization,
  Price,
  Product,
  ProductChanges,
  Subscription,
} from '../../server/polar.ts';

const YEAR = 365 * 24 * 60 * 60 * 1000;

type Metadata = Product['metadata'];

interface StoredProduct extends Product {
  isRecurring: boolean;
}

interface StoredSubscription extends Subscription {
  id: string;
  metadata: Metadata;
}

interface StoredOrder extends Order {
  id: string;
  metadata: Metadata;
  isRecurring: boolean;
}

class Refusal extends Error {
  readonly status: number;
  readonly answer: object;

  constructor(status: number, answer: object) {
    super(JSON.stringify(answer));
    this.status = status;
    this.answer = answer;
  }
}

type Way = (string | number)[];

const invalid = (loc: Way, msg: string, type = 'value_error', input: unknown = null) =>
  new Refusal(422, { detail: [{ type, loc: ['body', ...loc], msg, input }] });

/** What is wrong with a new price. Polar explains first why it is not one of the old ones. */
const invalidPrice = (field: string, msg: string, type: string, input: unknown) => {
  const id = { type: 'missing', loc: ['body', 'prices', 0, 'ExistingProductPrice', 'id'] };
  const loc = ['body', 'prices', 0, 'function-before[_coerce_legacy_free_price()]', 'fixed', field];
  const problems = [
    { ...id, msg: 'Field required', input },
    { type, loc, msg, input },
  ];
  return new Refusal(422, { error: 'RequestValidationError', detail: problems });
};

const KNOWN = new Set(CURRENCIES);
const OTHERS = "Input should be 'aed', 'all', 'amd', 'aoa', 'ars', 'aud' or many more";

/** An in-memory Polar that speaks the part of its API that NoteSync uses. */
export class FakePolar {
  readonly token = 'polar_oat_test';
  readonly organization: Organization = {
    id: 'org-1',
    default_presentment_currency: 'usd',
    capabilities: { checkout_payments: true },
  };
  readonly products = new Map<string, StoredProduct>();
  readonly checkouts = new Map<string, NewCheckout>();
  readonly orders: StoredOrder[] = [];
  readonly subscriptions: StoredSubscription[] = [];
  readonly requests: { method: string; path: string; body: unknown }[] = [];
  /** Nobody can reach it. */
  isDown = false;
  /** There were more requests than it allows in a minute. */
  isBusy = false;

  readonly fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body: unknown = init.body ? JSON.parse(String(init.body)) : null;
    const path = url.pathname.replace(/^\/v1/, '');
    this.requests.push({ method, path, body });
    if (this.isDown) throw new TypeError('fetch failed');
    if (this.isBusy) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    const headers = new Headers(init.headers);
    try {
      if (headers.get('authorization') !== `Bearer ${this.token}`) {
        throw new Refusal(401, { error: 'invalid_token', error_description: 'It is not valid.' });
      }
      if (headers.get('polar-version') !== '2026-10') throw new Error('No version was asked for');
      return Response.json(this.#answer(method, path, url.searchParams, body));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return Response.json(error.answer, { status: error.status });
    }
  };

  #answer(method: string, path: string, query: URLSearchParams, body: unknown): object {
    const [, kind, id] = path.split('/');
    switch (`${method} ${kind}`) {
      case 'GET organizations':
        return this.#page([this.organization]);
      case 'PATCH organizations':
        return this.#move(body as { default_presentment_currency: string });
      case 'GET products':
        return this.#page(this.#filter([...this.products.values()], query));
      case 'POST products':
        return this.#create(body as NewProduct);
      case 'PATCH products':
        return this.#change(id ?? '', body as ProductChanges);
      case 'GET orders': {
        const isRecurring = query.get('product_billing_type') === 'recurring';
        const orders = this.orders.filter((order) => order.isRecurring === isRecurring);
        return this.#page(this.#filter(orders, query));
      }
      case 'GET subscriptions':
        return this.#page(this.#filter(this.subscriptions, query));
      case 'POST checkouts':
        return this.#sell(body as NewCheckout);
      case 'POST customer-sessions': {
        const { customer_id, return_url } = body as Record<string, string>;
        const back = encodeURIComponent(return_url ?? '');
        return { customer_portal_url: `https://sandbox.polar.sh/portal/${customer_id}?to=${back}` };
      }
      default:
        throw new Refusal(404, { error: 'ResourceNotFound', detail: 'Not found' });
    }
  }

  #page<T>(items: T[]): object {
    return { items, pagination: { total_count: items.length, max_page: 1 } };
  }

  #filter<T extends { metadata: Metadata }>(items: T[], query: URLSearchParams): T[] {
    const wanted = [...query].flatMap(([name, value]) => {
      const key = /^metadata\[(.+)\]$/.exec(name)?.[1];
      return key ? [[key, value] as const] : [];
    });
    return items.filter(({ metadata }) =>
      wanted.every(([key, value]) => String(metadata[key]) === value),
    );
  }

  #move({ default_presentment_currency: currency }: { default_presentment_currency: string }) {
    const field = ['default_presentment_currency'];
    if (!KNOWN.has(currency)) throw invalid(field, OTHERS, 'enum', currency);
    for (const { is_archived, prices } of this.products.values()) {
      if (is_archived || prices.some((price) => price.price_currency === currency)) continue;
      throw invalid(field, 'All active products must have prices in the new currency.');
    }
    this.organization.default_presentment_currency = currency;
    return this.organization;
  }

  #price({ price_amount, price_currency, amount_type }: NewPrice): Price {
    if (!KNOWN.has(price_currency)) {
      throw invalidPrice('price_currency', OTHERS, 'enum', price_currency);
    }
    if (price_amount < 50) {
      const message = 'Amount must be at least $0.50 or 0 for free pricing';
      throw invalidPrice('price_amount', message, 'minimum_price', price_amount);
    }
    if (price_amount > 99_999_999) {
      const message = 'Amount must be at most $999,999.99';
      throw invalidPrice('price_amount', message, 'maximum_price', price_amount);
    }
    return { id: randomUUID(), amount_type, price_amount, price_currency, is_archived: false };
  }

  #check(prices: Price[]): void {
    const currency = this.organization.default_presentment_currency;
    if (prices.some((price) => price.price_currency === currency)) return;
    const message = 'default presentment currency must be present in the prices.';
    throw invalid(['prices'], `The organization's ${message}`);
  }

  #create(product: NewProduct): Product {
    const prices = product.prices.map((price) => this.#price(price));
    this.#check(prices);
    const created: StoredProduct = {
      id: randomUUID(),
      created_at: new Date(Date.UTC(2026, 0, 1, 0, this.products.size)).toISOString(),
      name: product.name,
      is_archived: false,
      metadata: product.metadata,
      prices,
      isRecurring: product.recurring_interval === 'year',
    };
    this.products.set(created.id, created);
    return created;
  }

  #change(id: string, { prices, ...changes }: ProductChanges): Product {
    const product = this.products.get(id);
    if (!product) throw new Refusal(404, { error: 'ResourceNotFound', detail: 'Not found' });
    if (prices) {
      const next = prices.map((price) => {
        if (!('id' in price)) return this.#price(price);
        const known = product.prices.find(({ id }) => id === price.id);
        if (!known) throw invalid(['prices'], 'Price does not exist.');
        return known;
      });
      this.#check(next);
      product.prices = next;
    }
    return Object.assign(product, changes);
  }

  #sell(checkout: NewCheckout): object {
    const id = randomUUID();
    if (!checkout.products.every((each) => this.products.get(each)?.is_archived === false)) {
      throw invalid(['products'], 'Product is archived.');
    }
    this.checkouts.set(id, checkout);
    return { id, url: `https://sandbox.polar.sh/checkout/${id}` };
  }

  /** Someone pays on the page of a checkout. Returns the address that they go to afterwards. */
  pay(checkoutUrl: string): string {
    const id = new URL(checkoutUrl).pathname.split('/').at(-1) ?? '';
    const checkout = this.checkouts.get(id);
    const product = this.products.get(checkout?.products[0] ?? '');
    if (!checkout || !product) throw new Error(`There is no checkout ${id}`);
    const { metadata } = checkout;
    const { isRecurring } = product;
    const customer_id = `customer of ${checkout.customer_email}`;
    this.orders.push({ id: randomUUID(), status: 'paid', customer_id, metadata, isRecurring });
    if (isRecurring) {
      this.subscriptions.push({
        id: randomUUID(),
        status: 'active',
        current_period_end: new Date(Date.now() + YEAR).toISOString(),
        cancel_at_period_end: false,
        ends_at: null,
        customer_id,
        metadata,
      });
    }
    return checkout.success_url;
  }
}
