import { type Context, Hono } from 'hono';
import type { Operator } from '../config.ts';
import type { Offers } from '../offers.ts';
import { home, type KnownOffers } from './home.ts';
import { bodyOf, headOf, type Page } from './layout.ts';
import { missing } from './missing.ts';
import { privacy } from './privacy.ts';
import { terms } from './terms.ts';

export interface SiteOptions {
  operator: Operator;
  announcement: string | null;
  /** Missing if nothing can ever be for sale here. Resolves to null if nothing is right now. */
  offers: (() => Promise<Offers | null>) | null;
  /** Returns site.html, the frame around all pages. */
  readFrame: (path: string) => Promise<string>;
  originOf: (c: Context) => string;
}

interface Site {
  routes: Hono;
  /** For addresses without anything behind them. */
  notFound: (c: Context) => Response | Promise<Response>;
}

/** The public pages. Private copies of NoteSync don't have them. */
export function createSite(options: SiteOptions): Site {
  const { operator, announcement, offers, readFrame, originOf } = options;
  const routes = new Hono();

  const show = async (c: Context, page: Page, status: 200 | 404 = 200) => {
    const [frame, head, body] = await Promise.all([
      readFrame(c.req.path),
      headOf(page, originOf(c)),
      bodyOf(page, operator, announcement),
    ]);
    return c.html(
      frame.replace('<!--head-->', () => String(head)).replace('<!--body-->', () => String(body)),
      status,
    );
  };

  routes.get('/', async (c) => {
    // Without an answer from Polar, the page simply does not mention any prices.
    const known: KnownOffers = offers ? await offers().catch(() => undefined) : null;
    return show(c, home(known));
  });
  routes.get('/privacy', (c) => show(c, privacy(operator, offers !== null)));
  routes.get('/terms', (c) => show(c, terms(operator, offers !== null)));

  return {
    routes,
    notFound: (c) =>
      c.req.header('accept')?.includes('text/html')
        ? show(c, missing, 404)
        : c.text('404 Not Found', 404),
  };
}
