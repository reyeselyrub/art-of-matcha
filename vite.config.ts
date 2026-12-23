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

const apiTarget = process.env.AOM_API_TARGET || 'http://127.0.0.1:8787';
const devHost = process.env.VITE_DEV_HOST || undefined;

export default defineConfig({
  plugins: [react(), guardDemoBuildMode()],
  css: {
    modules: { localsConvention: 'camelCaseOnly' },
  },
  server: {
    // Proxies /api calls from Vite to the local Cloudflare Worker (started automatically by `npm run dev`).
    // Bind to localhost by default; set VITE_DEV_HOST=0.0.0.0 explicitly for LAN device testing.
    ...(devHost ? { host: devHost } : {}),
    proxy: { '/api': apiTarget },
  },
  preview: {
    // Keeps /api working when previewing dist/ via Vite alongside a local Worker.
    proxy: { '/api': apiTarget },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
  },
});
