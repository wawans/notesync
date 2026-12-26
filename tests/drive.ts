/**
 * Runs the tests of the sync with a real Google Drive:
 *
 *   npm run test:drive
 *
 * The first time, it asks for access to a Drive and remembers it in .env.live. NoteSync can only
 * see files that it has created itself, and the tests stay in a folder of their own, which they
 * remove at the end. "npm run test:drive -- --sign-in" switches to another account.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import {
  authorizationUrl,
  DRIVE_SCOPE,
  exchangeCode,
  type GoogleClient,
} from '../server/google.ts';

const ACCESS = '.env.live';
/** The one that "npm run dev" uses as well. */
const REDIRECT_URI = 'http://localhost:5180/api/auth/callback';

async function signIn(client: GoogleClient): Promise<string> {
  const state = randomBytes(16).toString('base64url');
  console.log(`
1. Stop "npm run dev" if it is running.
2. Open this address, and allow the access to Google Drive:

${authorizationUrl(client, REDIRECT_URI, state)}

3. The browser ends up at a page that it cannot reach. That is fine. Copy its address.
`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = new URL((await terminal.question('Paste the address: ')).trim()).searchParams;
  terminal.close();
  if (answer.get('state') !== state) throw new Error('That address is from another attempt.');
  const tokens = await exchangeCode(fetch, client, answer.get('code') ?? '', REDIRECT_URI);
  if (!tokens.refreshToken || !tokens.scopes.includes(DRIVE_SCOPE)) {
    throw new Error('Google did not allow the access to Drive.');
  }
  await writeFile(ACCESS, `DRIVE_REFRESH_TOKEN=${tokens.refreshToken}\n`, { mode: 0o600 });
  return tokens.refreshToken;
}

/** Resolves with the exit code, and with what was printed unless that is on the screen already. */
function run(script: string, args: string[], isQuiet = false): Promise<[number, string]> {
  const child = spawn(process.execPath, [script, ...args], {
    stdio: ['ignore', isQuiet ? 'pipe' : 'inherit', 'inherit'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += chunk;
  });
  return new Promise((resolve) => child.once('close', (code) => resolve([code ?? 1, output])));
}

for (const file of ['.env', ACCESS]) if (existsSync(file)) process.loadEnvFile(file);
const { GOOGLE_CLIENT_ID: clientId = '', GOOGLE_CLIENT_SECRET: clientSecret = '' } = process.env;
if (!clientId || !clientSecret) {
  throw new Error('Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET into .env first.');
}
if (!process.env.DRIVE_REFRESH_TOKEN || process.argv.includes('--sign-in')) {
  const client = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
  process.env.DRIVE_REFRESH_TOKEN = await signIn(client);
}

// Most of the time goes into waiting for Google, so they can just as well wait together.
const [[browsers, output], [devices]] = await Promise.all([
  run('node_modules/@playwright/test/cli.js', ['test', '--project', 'real-drive'], true),
  run('node_modules/vitest/vitest.mjs', ['run', '--project', 'real-drive']),
]);
console.log(output);
process.exit(browsers || devices);
