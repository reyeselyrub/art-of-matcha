/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function guardDemoBuildMode(): Plugin {
  return {
    name: 'aom-guard-demo-build-mode',
    apply: 'build',
    configResolved(resolved) {
      const demoFlag =
        String(process.env.VITE_PUBLIC_DEMO_MODE ?? resolved.env?.VITE_PUBLIC_DEMO_MODE ?? '').toLowerCase() === 'true';
      if (!demoFlag) return;

      if (process.env.AOM_DEMO_BUILD !== '1') {
        throw new Error(
          '[Art of Matcha] Blocked build: VITE_PUBLIC_DEMO_MODE=true is not permitted in standard or production builds. Use "npm run build:demo" only for the isolated art-of-matcha-demo environment.',
        );
      }
      if (
        String(process.env.SQUARE_ENVIRONMENT ?? '').toLowerCase() === 'production' ||
        process.env.AOM_PRODUCTION_DEPLOY === '1'
      ) {
        throw new Error(
          '[Art of Matcha] Blocked build: VITE_PUBLIC_DEMO_MODE=true cannot be combined with a production Square deployment.',
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), guardDemoBuildMode()],
  css: {
    modules: { localsConvention: 'camelCaseOnly' },
  },
  server: {
    // `npm run dev` + `npm run dev:api`: browser calls to /api go to the local Worker (wrangler dev).
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
  preview: {
    // `npm run preview` + `npm run dev:api`: keeps /api working when previewing dist/ via Vite.
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
  },
});
