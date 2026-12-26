import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import { type Context, Hono } from 'hono';
import { type Account, GrantRejected } from './google.ts';
import {
  findMistake,
  isForSale,
  type OfferName,
  type Offers,
  type PlanAnswer,
  type PriceSettings,
} from './offers.ts';
import { PolarError } from './polar.ts';
import type { Shop } from './shop.ts';

export interface ShopRoutesOptions {
  shop: Shop;
  /** The address of the Google account that may set the prices. */
  adminEmail: string;
  /** Asks Google who is signed in. Throws `GrantRejected` if nobody is. */
  whoIs: (c: Context) => Promise<Account>;
  hasSession: (c: Context) => boolean;
  originOf: (c: Context) => string;
  log: (message: string) => void;
}

/** Addresses that mean nothing outside of the network they are used in. */
const PRIVATE_IP = /^(?:10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|::1$|f[cde])/i;

/** The address someone comes from, as far as a proxy in front of this server tells. */
function publicIpOf(c: Context): string | null {
  // Missing when there is no real connection behind the request, as in some tests.
  const hasConnection = (c.env as { incoming?: unknown } | undefined)?.incoming !== undefined;
  const ip =
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    (hasConnection ? getConnInfo(c).remote.address : undefined) ??
    '';
  return isIP(ip) > 0 && !PRIVATE_IP.test(ip.replace(/^::ffff:/i, '')) ? ip : null;
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

function readOffers(body: Record<string, unknown>): Offers {
  const priceOf = (value: unknown) => (value === null ? null : Number(value ?? Number.NaN));
  return {
    currency: String(body.currency ?? '').toLowerCase(),
    freeNotes: Number(body.freeNotes ?? Number.NaN),
    yearly: priceOf(body.yearly),
    once: priceOf(body.once),
  };
}

/** Everything about plans. Belongs below /api/auth, because the browser sends the session only there. */
export function shopRoutes(options: ShopRoutesOptions): Hono {
  const { shop, whoIs, hasSession, originOf, log } = options;
  const isAdmin = ({ email }: Account) => email.toLowerCase() === options.adminEmail.toLowerCase();
  const routes = new Hono();

  routes.onError((error, c) => {
    if (error instanceof GrantRejected) return c.json({ error: 'signed_out' }, 401);
    log(`${c.req.method} ${c.req.path} failed: ${error.message}`);
    // Only the admin can do something about what Polar says.
    const message = error instanceof PolarError && c.req.path.endsWith('/prices') && error.message;
    return c.json({ error: 'unavailable', ...(message && { message }) }, 502);
  });

  routes.get('/plan', async (c) => {
    const [offers, account] = await Promise.all([
      shop.offers(),
      hasSession(c)
        ? whoIs(c).catch((error) => {
            if (error instanceof GrantRejected) return null;
            throw error;
          })
        : null,
    ]);
    return c.json<PlanAnswer>({
      offers: isForSale(offers) ? offers : null,
      plan: account && (await shop.planOf(account)),
      isAdmin: account !== null && isAdmin(account),
    });
  });

  routes.post('/checkout', async (c) => {
    const { offer } = await readBody(c);
    if (offer !== 'yearly' && offer !== 'once') return c.json({ error: 'unknown_offer' }, 400);
    const account = await whoIs(c);
    // They may have bought it on another device a moment ago.
    if ((await shop.planOf(account)).type !== 'free') return c.json({ error: 'has_plan' }, 409);
    const buyer = { account, ip: publicIpOf(c), origin: originOf(c) };
    const url = await shop.checkout(offer satisfies OfferName, buyer);
    return url ? c.json({ url }) : c.json({ error: 'not_for_sale' }, 409);
  });

  routes.post('/portal', async (c) => {
    const url = await shop.portal(await whoIs(c), originOf(c));
    return url ? c.json({ url }) : c.json({ error: 'nothing_bought' }, 404);
  });

  routes.use('/prices', async (c, next) => {
    if (!isAdmin(await whoIs(c))) return c.json({ error: 'not_admin' }, 403);
    return next();
  });

  routes.get('/prices', async (c) => c.json<PriceSettings>(await shop.settings()));

  routes.put('/prices', async (c) => {
    const offers = readOffers(await readBody(c));
    const message = findMistake(offers);
    if (message) return c.json({ error: 'mistake', message }, 400);
    return c.json<PriceSettings>(await shop.change(offers));
  });

  return routes;
}
