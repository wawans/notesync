import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { repository, version } from './server/about.ts';
import { createApp } from './server/app.ts';
import { loadConfig } from './server/config.ts';

const root = import.meta.dirname;
const SITE = ['/', '/privacy', '/terms'];

/** Runs the server inside of Vite, so that one process is enough. Vite serves the app itself. */
function server(env: Record<string, string>): Plugin {
  return {
    name: 'notesync:server',
    apply: 'serve',
    configureServer(vite) {
      const config = loadConfig(env);
      const readFrame = async (url: string) =>
        vite.transformIndexHtml(url, await readFile(path.join(root, 'site.html'), 'utf8'));
      const listener = getRequestListener(createApp({ config, readFrame }).fetch);
      vite.middlewares.use((request, response, next) => {
        const address = request.url?.split('?')[0] ?? '';
        const isOurs = address.startsWith('/api/') || (config.operator && SITE.includes(address));
        if (isOurs) void listener(request, response);
        else next();
      });
    },
  };
}

/** What Vite does not find by itself: fonts, which come with the styles, and the service worker. */
const ALSO_INSIDE = [
  '@fontsource-variable/ibm-plex-sans',
  '@fontsource/ia-writer-quattro',
  '@fontsource/ibm-plex-mono',
  'workbox-core',
  'workbox-expiration',
  'workbox-precaching',
  'workbox-routing',
  'workbox-strategies',
];

/** Completes the list of licences that `build.license` writes. */
function moreLicenses(fileName: string): Plugin {
  return {
    name: 'notesync:licenses',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const list = bundle[fileName];
        if (list?.type !== 'asset') return;
        const more = ALSO_INSIDE.map((name) => {
          const folder = path.join(root, 'node_modules', name);
          const about = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8'));
          const text = readFileSync(path.join(folder, 'LICENSE'), 'utf8').trim();
          return `## ${name} - ${about.version} (${about.license})\n\n${text}\n`;
        });
        list.source = `${String(list.source).trim()}\n\n${more.join('\n')}`;
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  resolve: { alias: { '@': path.join(root, 'src') } },
  define: { __APP__: JSON.stringify({ version, repository }) },
  server: { port: 5180 },
  build: {
    target: 'es2023',
    // CodeMirror, Markdown and React come to a bit more than the default limit.
    chunkSizeWarningLimit: 1500,
    // The app, and the frame around the public pages.
    rolldownOptions: { input: ['index.html', 'site.html'] },
    license: { fileName: 'licenses.txt' },
  },
  plugins: [
    react(),
    tailwindcss(),
    server(loadEnv(mode, root, '')),
    moreLicenses('licenses.txt'),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        id: '/',
        name: 'NoteSync',
        short_name: 'NoteSync',
        description: 'Markdown notes with a visual editor and Google Drive sync',
        start_url: '/app',
        scope: '/',
        display: 'standalone',
        background_color: '#edf2f5',
        theme_color: '#edf2f5',
        categories: ['productivity', 'utilities'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          {
            name: 'New note',
            url: '/app?new',
            icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: [
          // Other scripts are loaded when a note uses them. Then they are kept as well.
          '**/*-{cyrillic,cyrillic-ext,greek,vietnamese,latin-ext,symbols2}-*.woff2',
          // The public pages and the demo need a connection.
          'site.html',
          'share.png',
          'assets/{site,notes,route}-*',
        ],
        // Otherwise the app would take the place of the homepage.
        directoryIndex: null,
        navigateFallback: '/index.html',
        // Compared with everything behind the domain, such as "/app?new".
        navigateFallbackAllowlist: [/^\/app(?:\?|$)/],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith('.woff2'),
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 40 } },
          },
          {
            // The server knows whether this is a homepage or the way to the app. Without a
            // connection it can only be the app.
            urlPattern: ({ url, request, sameOrigin }) =>
              sameOrigin && request.mode === 'navigate' && url.pathname === '/',
            handler: 'NetworkOnly',
            options: { precacheFallback: { fallbackURL: '/index.html' } },
          },
        ],
      },
    }),
  ],
}));
