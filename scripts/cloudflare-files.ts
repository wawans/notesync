/*
 * What Cloudflare Pages reads from the folder it publishes, to do what server/app.ts does for the
 * static files: the content security policy, the cache headers and which addresses run a Function.
 * They are written next to the built client, never into public/, so that the container does not
 * get them.
 */

/** The same policy as `policyFor` in server/app.ts. A test compares them. */
const policy = (frameAncestors: string): string =>
  [
    "default-src 'none'",
    "script-src 'self'",
    // CodeMirror and the toast library inject style elements at runtime.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    // Notes may embed pictures, sound and video from anywhere.
    'img-src * data: blob:',
    'media-src * data: blob:',
    "connect-src 'self' https://www.googleapis.com",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');

/** Cloudflare adds the values of every rule that matches an address. "!" takes one away again. */
export const headersFile = `/*
  Content-Security-Policy: ${policy("'none'")}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cache-Control: no-cache

# Vite puts a content hash in every file name under /assets.
/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable

# The homepage of a public copy shows the demo in a frame. There is none here, but the app is the same.
/demo
  ! Content-Security-Policy
  Content-Security-Policy: ${policy("'self'")}
`;

/**
 * Only the API, the health check and the redirect from / run a Function. A Function is the one
 * thing that keeps the query string of "/?new" for sure. Everything else is a free static file.
 */
export const routesFile = `${JSON.stringify({ version: 1, include: ['/', '/api/*', '/healthz'], exclude: [] }, null, 2)}\n`;
