import { existsSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { ConfigError, loadConfig, type ServerConfig } from './config.ts';

const clientDir = path.resolve(import.meta.dirname, '../dist');

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readConfig(): ServerConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) fail(`Configuration error: ${error.message}`);
    throw error;
  }
}

const config = readConfig();
if (!existsSync(path.join(clientDir, 'index.html'))) {
  fail(`No build found in ${clientDir}. Run "npm run build" first.`);
}

const server = serve(
  {
    fetch: createApp({ config, clientDir: path.relative(process.cwd(), clientDir) }).fetch,
    port: config.port,
    hostname: config.host,
    // Google puts the IDs of all files that were picked into the address. Node's limit is 16 KB.
    serverOptions: { maxHeaderSize: 64 * 1024 },
  },
  ({ port }) => {
    console.log(`NoteSync is running on ${config.publicUrl ?? `http://localhost:${port}`}`);
    if (!config.google) {
      console.log('Google Drive sync is off: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
    } else if (config.publicUrl) {
      console.log(`Authorized redirect URI: ${config.publicUrl}/api/auth/callback`);
    }
    if (config.operator) console.log('The homepage, the privacy policy and the terms are public.');
    if (config.sales?.isTest) console.log('Plans are sold in the sandbox of Polar, without money.');
  },
);

server.once('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  fail(`Port ${config.port} is taken by another program. Set PORT to use a different one.`);
});

// As PID 1 in a container, Node only stops on a signal that has a handler.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
