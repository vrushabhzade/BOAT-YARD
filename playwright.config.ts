import { defineConfig, type Project } from '@playwright/test';

// Viewport smoke test (task 8.3, Req 22.1). Kept apart from Vitest: Vitest
// only picks up tests/**, Playwright only e2e/**. The specs serve the built
// client from dist/client through request interception and mock /api/*, so
// no dev server or Devvit playtest is needed. `npm run test:e2e` builds first.
//
// Playwright requires a default export here.

/** A phone-like Chromium: overlay scrollbars, touch, meta viewport honoured. */
const phone: NonNullable<Project['use']> = {
  browserName: 'chromium',
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
};

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'phone-360x640',
      use: { ...phone, viewport: { width: 360, height: 640 } },
    },
    {
      name: 'phone-430x932',
      use: { ...phone, viewport: { width: 430, height: 932 } },
    },
  ],
});
