import path from 'path'

import { defineConfig } from 'vitest/config'

import { combatPlugins } from '../../vite-plugins/combat.config.ts'

export default defineConfig({
  plugins: combatPlugins(),
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '../../src'),
    },
  },
  test: {
    include: ['tests/snapshots/**/*.test.ts'],
    globals: true,
    testTimeout: 10000,
  },
})
