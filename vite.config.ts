import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { createApp } from './server/app.ts';
import { loadConfig } from './server/config.ts';

/** Runs the sign-in part of the server inside of Vite, so that one process is enough. */
function api(env: Record<string, string>): Plugin {
  return {
    name: 'notesync:api',
    apply: 'serve',
    configureServer(server) {
      const listener = getRequestListener(createApp({ config: loadConfig(env) }).fetch);
      server.middlewares.use((request, response, next) => {
        if (request.url?.startsWith('/api/')) void listener(request, response);
        else next();
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: { port: 5180 },
  build: {
    target: 'es2023',
    // CodeMirror, Markdown and React come to a bit more than the default limit.
    chunkSizeWarningLimit: 1500,
  },
  plugins: [
    react(),
    tailwindcss(),
    api(loadEnv(mode, import.meta.dirname, '')),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        id: '/',
        name: 'NoteSync',
        short_name: 'NoteSync',
        description: 'Markdown notes with a visual editor and Google Drive sync',
        start_url: '/',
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
            url: '/?new',
            icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Other scripts are loaded when a note uses them. Then they are kept as well.
        globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,vietnamese,latin-ext,symbols2}-*.woff2'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/healthz$/],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith('.woff2'),
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 40 } },
          },
        ],
      },
    }),
  ],
}));
