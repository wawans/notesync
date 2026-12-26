/* Polar (https://polar.sh) sells the plans. It takes the money, pays the taxes, and writes the invoices. */

const LIVE = 'https://api.polar.sh/v1';
const SANDBOX = 'https://sandbox-api.polar.sh/v1';
/** Polar keeps old versions of its API alive, so nothing changes until we ask for it. */
const VERSION = '2026-10';
/** The most that Polar puts on one page. */
const PAGE = 100;

type Metadata = Record<string, string | number | boolean>;

export interface Price {
  id: string;
  amount_type: string;
  price_amount?: number;
  price_currency?: string;
  is_archived: boolean;
}

export interface Product {
  id: string;
  name: string;
  created_at: string;
  is_archived: boolean;
  metadata: Metadata;
  prices: Price[];
}

export interface Subscription {
  status: string;
  current_period_end: string;
  cancel_at_period_end: boolean;
  ends_at: string | null;
  customer_id: string;
}

export interface Order {
  status: string;
  customer_id: string;
}

export interface Organization {
  id: string;
  default_presentment_currency: string;
  capabilities: { checkout_payments: boolean };
}

export interface NewPrice {
  amount_type: 'fixed';
  price_amount: number;
  price_currency: string;
}

export interface ProductChanges {
  is_archived?: boolean;
  /** Replaces all that is there. */
  metadata?: Metadata;
  /**
   * Replaces all prices. Those that stay go by their ID. One of them has to be in the default
   * currency of the organization.
   */
  prices?: (NewPrice | Pick<Price, 'id'>)[];
}

export interface NewProduct {
  name: string;
  description: string;
  visibility: 'private';
  /** Missing if people pay only once. */
  recurring_interval?: 'year';
  metadata: Metadata;
  prices: NewPrice[];
}

export interface NewCheckout {
  products: string[];
  customer_email?: string;
  customer_ip_address?: string;
  /** Ends up on the order and on the subscription as well. */
  metadata: Metadata;
  success_url: string;
  return_url: string;
}

/** Polar did not do what it was asked to. The message is meant for the admin. */
export class PolarError extends Error {}

/** What Polar has against one field of a request. */
interface Problem {
  type: string;
  /** The way to the field. */
  loc: (string | number)[];
  msg: string;
  input: unknown;
}

/** With these, the message says it all. */
const SENTENCES = new Set(['value_error', 'minimum_price', 'maximum_price']);

function describeProblem({ type, loc, msg, input }: Problem): string {
  // Polar's own message lists everything it knows.
  if (type === 'enum') return `Polar does not know “${input}”.`;
  if (!SENTENCES.has(type)) return `${loc.at(-1)}: ${msg}`;
  return `${msg.replace(' or 0 for free pricing', '').replace(/\.$/, '')}.`;
}

/** Polar says what is wrong in one sentence, or in a list with one entry for each field. */
function describe(status: number, answer: unknown): string {
  if (status === 401) return 'Polar does not accept the token in POLAR_TOKEN.';
  if (status === 429) return 'Polar has no time right now. Please try again in a minute.';
  const { error, error_description, detail } = (answer ?? {}) as Record<string, unknown>;
  if (Array.isArray(detail)) {
    // A price can be a new one or one that is there already, and Polar explains why it is neither.
    const problems = (detail as Problem[]).filter(
      ({ loc }) => !loc.includes('ExistingProductPrice'),
    );
    return problems.map(describeProblem).join(' ');
  }
  return [detail, error_description, error].find((text) => typeof text === 'string') ?? `${status}`;
}

export class Polar {
  readonly #token: string;
  readonly #base: string;
  readonly #fetcher: typeof fetch;

  constructor(options: { token: string; isSandbox: boolean; fetcher: typeof fetch }) {
    this.#token = options.token;
    this.#base = options.isSandbox ? SANDBOX : LIVE;
    this.#fetcher = options.fetcher;
  }

  /** The one that the token is for. */
  async organization(): Promise<Organization> {
    const [organization] = await this.#list<Organization>('/organizations/');
    if (!organization) throw new PolarError('The token in POLAR_TOKEN is for no organization.');
    return organization;
  }

  changeCurrency(organizationId: string, currency: string): Promise<Organization> {
    return this.#request('PATCH', `/organizations/${organizationId}`, {
      default_presentment_currency: currency,
    });
  }

  products(metadata: Metadata): Promise<Product[]> {
    return this.#list('/products/', filterBy(metadata));
  }

  createProduct(product: NewProduct): Promise<Product> {
    return this.#request('POST', '/products/', product);
  }

  updateProduct(id: string, changes: ProductChanges): Promise<Product> {
    return this.#request('PATCH', `/products/${id}`, changes);
  }

  subscriptions(metadata: Metadata): Promise<Subscription[]> {
    return this.#list('/subscriptions/', filterBy(metadata));
  }

  /** Without the payments for subscriptions. */
  purchases(metadata: Metadata): Promise<Order[]> {
    return this.#list('/orders/', { ...filterBy(metadata), product_billing_type: 'one_time' });
  }

  /** Returns the address of a page where someone can pay. */
  async createCheckout(checkout: NewCheckout): Promise<string> {
    const { url } = await this.#request<{ url: string }>('POST', '/checkouts/', checkout);
    return url;
  }

  /** Returns the address of a page with the invoices of a customer. They can also cancel there. */
  async createPortal(customerId: string, returnUrl: string): Promise<string> {
    const session = await this.#request<{ customer_portal_url: string }>(
      'POST',
      '/customer-sessions/',
      { customer_id: customerId, return_url: returnUrl },
    );
    return session.customer_portal_url;
  }

  async #list<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const search = new URLSearchParams({ ...query, limit: String(PAGE) });
    return (await this.#request<{ items: T[] }>('GET', `${path}?${search}`)).items;
  }

  async #request<T>(method: string, path: string, body?: object): Promise<T> {
    let response: Response;
    let answer: unknown;
    try {
      response = await this.#fetcher(this.#base + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.#token}`,
          'Polar-Version': VERSION,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
      // Someone who asks too often gets an empty answer.
      answer = response.status === 429 ? null : await response.json();
    } catch (cause) {
      throw new PolarError('Polar can’t be reached right now.', { cause });
    }
    if (!response.ok) throw new PolarError(describe(response.status, answer));
    return answer as T;
  }
}

const filterBy = (metadata: Metadata): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => [`metadata[${key}]`, String(value)]),
  );
