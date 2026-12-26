import { createHash } from 'node:crypto';
import type { Account } from './google.ts';
import {
  centsIn,
  FIRST_OFFERS,
  type OfferName,
  type Offers,
  type Plan,
  type PriceSettings,
} from './offers.ts';
import type { NewPrice, Polar, Product } from './polar.ts';

/** How long the prices are used before Polar is asked again. */
const FRESH = 5 * 60_000;
/** The same after Polar did not answer. */
const RETRY = 30_000;

/** Marks the products in Polar that belong to NoteSync. */
const OURS = { notesync: 'plan' };
/** Whoever sells them can choose other names in Polar. */
const ABOUT = {
  yearly: {
    name: 'NoteSync Unlimited, one year',
    description: 'As many notes as you like, on all your devices. Renews every year.',
    recurring_interval: 'year',
  },
  once: {
    name: 'NoteSync Unlimited, for good',
    description: 'As many notes as you like, on all your devices. You pay only once.',
  },
} as const;
const OFFER_NAMES = ['yearly', 'once'] as const;

/** In all of these, the money has arrived or is still expected. */
const RUNNING = new Set(['active', 'trialing', 'past_due']);
const PAID = new Set(['paid', 'partially_refunded']);

type Products = { [Name in OfferName]?: Product };

export interface Buyer {
  account: Account;
  /** Tells Polar the country, and with it the tax. */
  ip: string | null;
  /** The address of this copy of NoteSync. */
  origin: string;
}

/** Polar does not have to know the ID of a Google account to recognize it. */
const markFor = ({ id }: Account) => ({
  notesync_account: createHash('sha256').update(`notesync-account:${id}`).digest('hex'),
});

function amountIn(product: Product | undefined, currency: string): number | null {
  const price = product?.prices.find(
    (each) => each.amount_type === 'fixed' && each.price_currency === currency && !each.is_archived,
  );
  return price?.price_amount === undefined ? null : price.price_amount / centsIn(currency);
}

function toPrice(amount: number, currency: string): NewPrice {
  return {
    amount_type: 'fixed',
    price_amount: Math.round(amount * centsIn(currency)),
    price_currency: currency,
  };
}

/**
 * Knows what is for sale and who has bought it. Nothing of that is stored here: the prices, the
 * number of free notes and the purchases are all kept by Polar.
 */
export class Shop {
  readonly #polar: Polar;
  readonly #isTest: boolean;
  readonly #log: (message: string) => void;
  #known: { offers: Offers; until: number } | null = null;
  #loading: Promise<Offers> | null = null;

  constructor(options: { polar: Polar; isTest: boolean; log: (message: string) => void }) {
    this.#polar = options.polar;
    this.#isTest = options.isTest;
    this.#log = options.log;
  }

  /** What is for sale, for anyone who asks. Can be a few minutes old. */
  async offers(): Promise<Offers> {
    const known = this.#known;
    if (known && Date.now() < known.until) return known.offers;
    this.#loading ??= this.#renew().finally(() => {
      this.#loading = null;
    });
    // Nobody has to wait for new prices while there are some.
    return known ? known.offers : this.#loading;
  }

  async #renew(): Promise<Offers> {
    try {
      return (await this.settings()).offers;
    } catch (error) {
      if (!this.#known) throw error;
      this.#log(`The prices could not be renewed: ${(error as Error).message}`);
      this.#known.until = Date.now() + RETRY;
      return this.#known.offers;
    }
  }

  /** What Polar says right now. */
  async settings(): Promise<PriceSettings> {
    const { organization, products } = await this.#look();
    const currency = organization.default_presentment_currency;
    const all = [products.yearly, products.once].filter((product) => product !== undefined);
    const source = all.find(({ is_archived }) => !is_archived) ?? all[0];
    const priceOf = (product: Product | undefined) =>
      product?.is_archived ? null : amountIn(product, currency);
    const offers: Offers = {
      currency,
      freeNotes: Number(source?.metadata.free_notes) || FIRST_OFFERS.freeNotes,
      yearly: priceOf(products.yearly),
      once: priceOf(products.once),
    };
    this.#known = { offers, until: Date.now() + FRESH };
    return {
      offers,
      isSaved: all.length > 0,
      isTest: this.#isTest,
      canSell: organization.capabilities.checkout_payments,
    };
  }

  /** People who pay every year keep the price they have signed up for. */
  async change(offers: Offers): Promise<PriceSettings> {
    const { organization, products } = await this.#look();
    if (organization.default_presentment_currency !== offers.currency) {
      // Every product needs a price in this currency, so it has to change before the prices do.
      await this.#polar.changeCurrency(organization.id, offers.currency);
    }
    for (const name of OFFER_NAMES) await this.#changeProduct(name, products[name], offers);
    return this.settings();
  }

  async planOf(account: Account): Promise<Plan> {
    const { subscription, purchase } = await this.#boughtBy(account);
    if (purchase) return { type: 'once' };
    if (!subscription) return { type: 'free' };
    return {
      type: 'yearly',
      until: subscription.ends_at ?? subscription.current_period_end,
      isEnding: subscription.cancel_at_period_end,
      isPastDue: subscription.status === 'past_due',
    };
  }

  /** Returns the address of the page to pay on. Null if this is not for sale. */
  async checkout(name: OfferName, { account, ip, origin }: Buyer): Promise<string | null> {
    const product = (await this.#look()).products[name];
    if (!product || product.is_archived) return null;
    return this.#polar.createCheckout({
      products: [product.id],
      ...(account.email && { customer_email: account.email }),
      ...(ip && { customer_ip_address: ip }),
      metadata: markFor(account),
      success_url: `${origin}/app?plan=bought`,
      return_url: `${origin}/app?plan=back`,
    });
  }

  /** Returns the address of the page with someone's invoices. Null if they have never bought. */
  async portal(account: Account, origin: string): Promise<string | null> {
    const { purchase, subscription } = await this.#boughtBy(account);
    const customerId = (purchase ?? subscription)?.customer_id;
    return customerId ? this.#polar.createPortal(customerId, `${origin}/app?plan=back`) : null;
  }

  async #boughtBy(account: Account) {
    const mark = markFor(account);
    const [purchases, subscriptions] = await Promise.all([
      this.#polar.purchases(mark),
      this.#polar.subscriptions(mark),
    ]);
    return {
      purchase: purchases.find(({ status }) => PAID.has(status)),
      subscription: subscriptions.find(({ status }) => RUNNING.has(status)),
    };
  }

  async #look() {
    const [organization, found] = await Promise.all([
      this.#polar.organization(),
      this.#polar.products(OURS),
    ]);
    const products: Products = {};
    // If there are two of a kind, the one that is for sale wins, and then the older one.
    const inOrder = found.toSorted(
      (a, b) =>
        Number(a.is_archived) - Number(b.is_archived) || a.created_at.localeCompare(b.created_at),
    );
    for (const product of inOrder) {
      const name = OFFER_NAMES.find((each) => each === product.metadata.offer);
      if (name) products[name] ??= product;
    }
    return { organization, products };
  }

  async #changeProduct(name: OfferName, product: Product | undefined, offers: Offers) {
    const { currency, freeNotes } = offers;
    const amount = offers[name];
    const metadata = { ...product?.metadata, ...OURS, offer: name, free_notes: freeNotes };
    if (amount === null) {
      // Nobody can buy it any more. Those who have it already keep it.
      if (product) await this.#polar.updateProduct(product.id, { is_archived: true, metadata });
      return;
    }
    const prices = [toPrice(amount, currency)];
    if (!product) {
      // Bought in any other way than through NoteSync, nobody would know whose it is.
      await this.#polar.createProduct({ ...ABOUT[name], visibility: 'private', metadata, prices });
      return;
    }
    const isNew = amountIn(product, currency) !== amount;
    await this.#polar.updateProduct(product.id, {
      is_archived: false,
      metadata,
      ...(isNew && { prices }),
    });
  }
}
