import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
// vitest/config's defineConfig is Vite's plus the `test` section.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // In development the browser only talks to Vite (localhost:5173), which forwards /api
    // to the API. Same origin for the browser means no CORS, and the refresh cookie
    // (path /api/auth) is sent normally. In production Caddy does the same job.
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx'],
      reporter: ['text-summary', 'json-summary'],
      // About 2 points below the numbers when this was added (94.6 / 80.6 / 93.4 / 96.0).
      thresholds: { statements: 92, branches: 78, functions: 91, lines: 94 },
    },
  },
});
