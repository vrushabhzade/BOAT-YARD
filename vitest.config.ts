import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts so tests don't load the Devvit, React and
// Tailwind build plugins.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
  },
});
