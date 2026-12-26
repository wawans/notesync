export interface ServerConfig {
  port: number;
  host: string;
  /** Origin the browser uses, e.g. https://notes.example.com. Derived per request when unset. */
  publicUrl: string | null;
  google: { clientId: string; clientSecret: string } | null;
  /** Key material for the session cookie. Falls back to the Google client secret. */
  sessionSecret: string | null;
  /** Who offers this copy to the public. Null if it is only for the people who run it. */
  operator: Operator | null;
  /** Null if nothing is for sale. Then everything is free and has no limit. */
  sales: Sales | null;
  /** What everyone who uses this copy should know, such as new terms. */
  announcement: string | null;
}

/** Shown on the public pages, so that people know who they are dealing with. */
export interface Operator {
  name: string;
  email: string;
  address: string | null;
}

export interface Sales {
  polarToken: string;
  /** Polar's sandbox works like the real thing, but without real money. */
  isTest: boolean;
  /** The Google account that may set the prices. */
  adminEmail: string;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function read(env: Env, name: string): string | null {
  return env[name]?.trim() || null;
}

/** Values that are of use only together. Null if there are none of them. */
function readAll<Name extends string>(
  env: Env,
  purpose: string,
  names: readonly Name[],
): Record<Name, string> | null {
  const values = names.map((name) => [name, read(env, name)] as const);
  const missing = values.filter(([, value]) => value === null).map(([name]) => name);
  if (missing.length === names.length) return null;
  if (missing.length > 0) {
    throw new ConfigError(
      `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing. ${purpose} needs ${names.join(' and ')}, or none of them.`,
    );
  }
  return Object.fromEntries(values) as Record<Name, string>;
}

function readSwitch(env: Env, name: string): boolean {
  const value = read(env, name)?.toLowerCase() ?? 'false';
  if (value !== 'true' && value !== 'false') {
    throw new ConfigError(`${name} must be true or false, got ${env[name]}`);
  }
  return value === 'true';
}

function checkEmail(name: string, email: string): string {
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new ConfigError(`${name} must be an e-mail address, got ${email}`);
  }
  return email;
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

function readOperator(env: Env): Operator | null {
  const operator = readAll(env, 'The public website', ['OPERATOR_NAME', 'OPERATOR_EMAIL']);
  if (!operator) return null;
  return {
    name: operator.OPERATOR_NAME,
    email: checkEmail('OPERATOR_EMAIL', operator.OPERATOR_EMAIL),
    address: read(env, 'OPERATOR_ADDRESS'),
  };
}

function readSales(env: Env): Sales | null {
  const sales = readAll(env, 'Selling plans', ['POLAR_TOKEN', 'ADMIN_EMAIL']);
  if (!sales) return null;
  return {
    polarToken: sales.POLAR_TOKEN,
    isTest: readSwitch(env, 'POLAR_SANDBOX'),
    adminEmail: checkEmail('ADMIN_EMAIL', sales.ADMIN_EMAIL),
  };
}

export function loadConfig(env: Env): ServerConfig {
  const google = readAll(env, 'Google Drive sync', ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
  const operator = readOperator(env);
  const sales = readSales(env);
  if (sales && !google) {
    throw new ConfigError(
      'Selling plans needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, because a plan belongs to a Google account.',
    );
  }
  if (sales && !operator) {
    throw new ConfigError(
      'Selling plans needs OPERATOR_NAME and OPERATOR_EMAIL, because people have to know who they buy from.',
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
    google: google && {
      clientId: google.GOOGLE_CLIENT_ID,
      clientSecret: google.GOOGLE_CLIENT_SECRET,
    },
    sessionSecret: read(env, 'SESSION_SECRET'),
    operator,
    sales,
    announcement: read(env, 'ANNOUNCEMENT'),
  };
}
