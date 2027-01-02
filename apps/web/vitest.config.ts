import { defineConfig } from 'vitest/config'

const STORE_TESTS = [
  'src/db/client.test.ts',
  'src/server/alerts/rounds.test.ts',
  'src/server/alerts/store.test.ts',
  'src/server/alerts/telegram-link.test.ts',
  'src/server/checkins.test.ts',
  'src/server/concurrency.test.ts',
  'src/server/history-retention.test.ts',
  'src/server/service.test.ts',
  'src/server/shared-components.test.ts',
]

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    globalSetup: ['./src/db/test-pg-setup.ts'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: [...STORE_TESTS, 'src/db/sqlite.test.ts', 'src/db/postgres.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'sqlite',
          environment: 'node',
          include: [...STORE_TESTS, 'src/db/sqlite.test.ts'],
          env: { BLASTMESH_TEST_DB: 'sqlite' },
        },
      },
      {
        extends: true,
        test: {
          name: 'postgresql',
          environment: 'node',
          include: [...STORE_TESTS, 'src/db/postgres.test.ts'],
          env: { BLASTMESH_TEST_DB: 'postgresql' },
          testTimeout: 15_000,
        },
      },
    ],
  },
})
