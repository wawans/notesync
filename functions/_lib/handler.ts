import { createFunctionsApp } from './app.ts';
import type { Bindings } from './config.ts';

const app = createFunctionsApp();

/** The part of what Cloudflare hands to a Pages Function that is used here. */
interface PagesContext {
  request: Request;
  env: Bindings;
}

/**
 * Not called onRequest: Cloudflare would make a route of this file too. The files that are routes
 * export it as onRequest.
 */
export const handle = ({ request, env }: PagesContext): Response | Promise<Response> =>
  app.fetch(request, env);
