/**
 * Builds NoteSync for Cloudflare Pages. This is the build command of the Pages project:
 *
 *   npm run build:cloudflare
 *
 * It runs the normal build, and then adds the files that only Cloudflare reads to dist/.
 */
import { spawnSync } from 'node:child_process';
import { copyFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { headersFile, routesFile } from './cloudflare-files.ts';

const dist = path.resolve(import.meta.dirname, '../dist');

const build = spawnSync('npm', ['run', 'build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (build.status !== 0) process.exit(build.status ?? 1);

await Promise.all([
  // Cloudflare shows app.html at /app, and demo.html at /demo. The server does the same with
  // index.html. A copy is less fragile than a rewrite rule: Cloudflare sends /index.html to /.
  copyFile(path.join(dist, 'index.html'), path.join(dist, 'app.html')),
  copyFile(path.join(dist, 'index.html'), path.join(dist, 'demo.html')),
  writeFile(path.join(dist, '_headers'), headersFile),
  writeFile(path.join(dist, '_routes.json'), routesFile),
  // The frame around the public pages, which a private copy does not have. The server hides it too.
  rm(path.join(dist, 'site.html'), { force: true }),
]);
console.log('Added app.html, demo.html, _headers and _routes.json to dist/.');
