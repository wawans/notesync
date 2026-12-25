import { defineConfig, devices } from '@playwright/test';

/** Runs against the production build in dist/, served by the real server. See tests/e2e/fixtures.ts. */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  outputDir: 'node_modules/.cache/playwright',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1360, height: 860 },
    launchOptions: {
      // No test may reach the internet. "notes.test" is an address without https.
      args: ['--host-resolver-rules=MAP notes.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    },
    // Only the tests about working offline need it. Elsewhere it would hide requests from the tests.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
});
