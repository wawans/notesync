import path from 'node:path';
import { defineConfig } from 'vitest/config';

const alias = { '@': path.resolve(import.meta.dirname, 'src') };

/** The tests of the sync, with a real Google Drive. Only "npm run test:drive" runs them there. */
const realDrive = {
  resolve: { alias },
  test: {
    name: 'real-drive',
    include: ['tests/unit/sync.test.ts', 'tests/unit/sync-fuzz.test.ts'],
    environment: 'node',
    setupFiles: ['fake-indexeddb/auto'],
    env: { TEST_DRIVE: 'real' },
    // Nearly all of the time is spent on waiting for Google.
    sequence: { concurrent: true },
    maxConcurrency: 16,
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'node',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['fake-indexeddb/auto'],
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'dom',
          include: ['tests/dom/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['fake-indexeddb/auto'],
        },
      },
      ...(process.env.DRIVE_REFRESH_TOKEN ? [realDrive] : []),
    ],
  },
});
