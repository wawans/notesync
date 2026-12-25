import { defineConfig, devices } from '@playwright/test';

/** Takes two browsers and a real Google Drive. Only "npm run test:drive" runs it. */
const REAL_DRIVE = 'real-drive.spec.ts';

const desktop = (name: string) => ({ ...devices[name], viewport: { width: 1360, height: 860 } });

/** Runs against the production build in dist/, served by the real server. See tests/e2e/fixtures.ts. */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  outputDir: 'node_modules/.cache/playwright',
  use: {
    // Only the tests about working offline need it. Elsewhere it would hide requests from the tests.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: REAL_DRIVE,
      use: {
        ...desktop('Desktop Chrome'),
        launchOptions: {
          // No test may reach the internet. "notes.test" is an address without https.
          args: [
            '--host-resolver-rules=MAP notes.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          ],
        },
      },
    },
    {
      name: 'firefox',
      testIgnore: REAL_DRIVE,
      use: {
        ...desktop('Desktop Firefox'),
        launchOptions: { firefoxUserPrefs: { 'network.dns.localDomains': 'notes.test' } },
      },
    },
    {
      name: 'webkit',
      testIgnore: REAL_DRIVE,
      use: desktop('Desktop Safari'),
    },
    ...(process.env.DRIVE_REFRESH_TOKEN
      ? [
          {
            name: 'real-drive',
            testMatch: REAL_DRIVE,
            outputDir: 'node_modules/.cache/playwright-real-drive',
            // A trace would hold the key to someone's Drive.
            use: { ...desktop('Desktop Chrome'), trace: 'off' as const },
          },
        ]
      : []),
  ],
});
