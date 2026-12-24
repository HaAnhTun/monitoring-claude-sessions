// Playwright configuration of the browser suite (04 11.4, CAW-170): the installed Chrome (no browser download; `MCS_PW_CHANNEL`
// picks another channel, an empty value the bundled Chromium), one worker, no retries, no `webServer` block: the specs of the
// lifecycle and the measurement start their own instances through the CLI, and the global setup starts the one of the smoke
// spec, each on a port the testkit allocates. Run it through `npm run test:e2e` inside the machine lock, after `npm run build`.
import { defineConfig } from '@playwright/test';

const channel = process.env['MCS_PW_CHANNEL'] ?? 'chrome';

export default defineConfig({
  testDir: './specs',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  workers: 1,
  retries: 0,
  fullyParallel: false,
  forbidOnly: true,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: './test-results',
  preserveOutput: 'failures-only',
  use: {
    ...(channel === '' ? {} : { channel }),
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
