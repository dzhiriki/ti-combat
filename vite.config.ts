/// <reference types="vitest" />
import { execSync } from 'child_process'
import path from 'path'

import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

import { combatPlugins } from './vite-plugins/combat.config.ts'
import { preactWithSourceMaps } from './vite-plugins/preact.ts'

// https://vite.dev/config/
export default defineConfig({
  // Build the module worker alongside the page, not as a separate worker
  // bundle. The page imports this entry's URL and shares its engine and data.
  input: ['index.html', 'src/combat/combat.worker.ts'],
  plugins: [
    ...combatPlugins(),
    {
      name: 'html-branch-title',
      apply: 'serve',
      transformIndexHtml(html) {
        const branch = execSync('git rev-parse --abbrev-ref HEAD')
          .toString()
          .trim()
        return html.replace(
          /<title>(.*?)<\/title>/,
          `<title>[${branch}] $1</title>`,
        )
      },
    },
    preactWithSourceMaps(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: false,
      devOptions: { enabled: false },
      workbox: {
        // Serve cached assets to the first open page without a reload.
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        navigateFallback: '/index.html',
        // Server-side routes: short-link redirects and the shortener API.
        navigateFallbackDenylist: [/^\/api\//, /^\/s\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  worker: { format: 'es', plugins: combatPlugins },
  experimental: {
    // Bundling helps browser development but adds overhead to Vitest.
    bundledDev: process.env.VITEST !== 'true',
  },
  server: {
    host: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  css: {
    transformer: 'lightningcss',
    lightningcss: {
      cssModules: {
        pattern: '[name]-[hash]__[local]',
      },
    },
  },
  test: {
    globals: true,
    css: true,
    // Persist transforms locally; avoid the write cost in clean CI runs.
    fsModuleCache: !process.env.CI,
    testTimeout: 10000,
    setupFiles: [
      'tests/utils/expect.ts',
      'tests/utils/for-each-side.ts',
      'tests/utils/shuffle-abilities.ts',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.worktrees/**',
      'tests/snapshots',
    ],
  },
})
