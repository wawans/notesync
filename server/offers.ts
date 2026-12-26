/* What is for sale. The app uses this file as well, so nothing in here may need Node.js. */

/** Pays every year, or only once. */
export type OfferName = 'yearly' | 'once';

export interface Offers {
  /** Three small letters, such as "usd". */
  currency: string;
  /** How many notes people can have without paying. */
  freeNotes: number;
  /** In whole units of the currency, so 19.5 means $19.50. Null if it is not offered. */
  yearly: number | null;
  once: number | null;
}

/** What is in the form when someone sets the prices for the first time. */
export const FIRST_OFFERS: Offers = { currency: 'usd', freeNotes: 50, yearly: 19, once: 39 };

export type Plan =
  | { type: 'free' }
  | { type: 'once' }
  | {
      type: 'yearly';
      /** The next payment, or the end if there is none. */
      until: string;
      isEnding: boolean;
      /** The last payment did not go through. Polar tries again for three weeks. */
      isPastDue: boolean;
    };

/** The answer of /api/auth/plan */
export interface PlanAnswer {
  /** Null if nothing is for sale. Then there is no limit either. */
  offers: Offers | null;
  /** Null as long as no Google account is connected, because plans belong to one. */
  plan: Plan | null;
  /** Whether this account may set the prices. */
  isAdmin: boolean;
}

/** The answer of /api/auth/prices, for the admin only. */
export interface PriceSettings {
  offers: Offers;
  /** False as long as nobody has ever saved any prices. */
  isSaved: boolean;
  /** No real money changes hands. */
  isTest: boolean;
  /** False while Polar still checks who the seller is. */
  canSell: boolean;
}

/** Some that people are likely to choose. Polar knows many more. */
export const CURRENCIES = [
  ...['usd', 'eur', 'gbp', 'aud', 'brl', 'cad', 'chf', 'czk', 'dkk', 'hkd', 'idr', 'inr', 'jpy'],
  ...['mxn', 'myr', 'nok', 'nzd', 'php', 'pln', 'sek', 'sgd', 'thb', 'zar'],
];

/** Those that Polar counts in whole units. That is not the same as having no coins for less. */
const WITHOUT_CENTS = new Set([
  ...['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga'],
  ...['pyg', 'rwf', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'],
]);

/** How many of its smallest units make a whole one. */
export const centsIn = (currency: string): number => (WITHOUT_CENTS.has(currency) ? 1 : 100);

export const isForSale = ({ yearly, once }: Offers): boolean => yearly !== null || once !== null;

/** "$19" and "$19.50" */
export function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/** Returns what is wrong with the settings, in words for the admin. Null if they are fine. */
export function findMistake({ currency, freeNotes, yearly, once }: Offers): string | null {
  if (!/^[a-z]{3}$/.test(currency)) return 'The currency needs three letters, such as USD.';
  if (!Number.isInteger(freeNotes) || freeNotes < 1 || freeNotes > 1_000_000) {
    return 'The number of free notes has to be a whole number, and at least 1.';
  }
  for (const price of [yearly, once]) {
    if (price === null) continue;
    if (!Number.isFinite(price) || price <= 0) return 'A price has to be more than zero.';
    const cents = price * centsIn(currency);
    if (Math.abs(cents - Math.round(cents)) > 1e-6) {
      return centsIn(currency) === 1
        ? 'Prices in this currency have to be whole numbers.'
        : 'A price can’t have more than two decimal places.';
    }
  }
  return null;
}
