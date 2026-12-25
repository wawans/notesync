export interface ServerConfig {
  port: number;
  host: string;
  /** Origin the browser uses, e.g. https://notes.example.com. Derived per request when unset. */
  publicUrl: string | null;
  google: { clientId: string; clientSecret: string } | null;
  /** Key material for the session cookie. Falls back to the Google client secret. */
  sessionSecret: string | null;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function read(env: Env, name: string): string | null {
  return env[name]?.trim() || null;
}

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

export function loadConfig(env: Env): ServerConfig {
  const clientId = read(env, 'GOOGLE_CLIENT_ID');
  const clientSecret = read(env, 'GOOGLE_CLIENT_SECRET');
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    const missing = clientId ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID';
    throw new ConfigError(
      `${missing} is missing. Google Drive sync needs both values, or neither.`,
    );
  }

  const rawPort = read(env, 'PORT') ?? '8080';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`PORT must be a number between 0 and 65535, got ${rawPort}`);
  }

  const publicUrl = read(env, 'PUBLIC_URL');
  return {
    port,
    host: read(env, 'HOST') ?? '0.0.0.0',
    publicUrl: publicUrl ? parsePublicUrl(publicUrl) : null,
    google: clientId && clientSecret ? { clientId, clientSecret } : null,
    sessionSecret: read(env, 'SESSION_SECRET'),
  };
}
