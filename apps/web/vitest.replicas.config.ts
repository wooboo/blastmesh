import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    name: 'replicas',
    environment: 'node',
    include: ['test/replicas.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 60_000,
    sequence: {
      concurrent: false,
    },
  },
})
