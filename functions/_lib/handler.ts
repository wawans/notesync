import { createFunctionsApp } from './app.ts';
import type { Bindings } from './config.ts';

const app = createFunctionsApp();

/** The part of what Cloudflare hands to a Pages Function that is used here. */
interface PagesContext {
  request: Request;
  env: Bindings;
}

/** One entry for every file in functions/ that Cloudflare turns into a route. */
export const onRequest = ({ request, env }: PagesContext): Response | Promise<Response> =>
  app.fetch(request, env);
