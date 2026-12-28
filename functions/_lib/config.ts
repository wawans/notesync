/* What server/config.ts reads for a private copy, from the bindings of a Cloudflare project. */

/** The variables and secrets of the Pages project, as the dashboard lists them. */
export type Bindings = {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  PUBLIC_URL?: string;
  SESSION_SECRET?: string;
  ANNOUNCEMENT?: string;
};

export interface FunctionsConfig {
  /** Origin the browser uses. Null: it is the origin of the request. */
  publicUrl: string | null;
  google: { clientId: string; clientSecret: string } | null;
  /** Key material for the session cookie. Falls back to the Google client secret. */
  sessionSecret: string | null;
  announcement: string | null;
}

export class ConfigError extends Error {}

const read = (value: string | undefined): string | null => value?.trim() || null;

function parsePublicUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`PUBLIC_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError(`PUBLIC_URL must start with https:// or http://, got ${raw}`);
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new ConfigError(
      `PUBLIC_URL must be an origin without a path, such as ${url.origin}. NoteSync needs its own (sub)domain.`,
    );
  }
  return url.origin;
}

export function readConfig(env: Bindings): FunctionsConfig {
  const clientId = read(env.GOOGLE_CLIENT_ID);
  const clientSecret = read(env.GOOGLE_CLIENT_SECRET);
  if ((clientId === null) !== (clientSecret === null)) {
    const missing = clientId === null ? 'GOOGLE_CLIENT_ID' : 'GOOGLE_CLIENT_SECRET';
    throw new ConfigError(
      `${missing} is missing. Google Drive sync needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or none of them.`,
    );
  }
  const publicUrl = read(env.PUBLIC_URL);
  return {
    publicUrl: publicUrl ? parsePublicUrl(publicUrl) : null,
    google: clientId && clientSecret ? { clientId, clientSecret } : null,
    sessionSecret: read(env.SESSION_SECRET),
    announcement: read(env.ANNOUNCEMENT),
  };
}
