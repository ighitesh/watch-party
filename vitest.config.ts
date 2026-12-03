import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    globalSetup: './test/globalSetup.ts',
    fileParallelism: false,
    testTimeout: 10000,
    env: {
      DATABASE_URL: 'postgres://watch:watch@localhost:54329/watchparty_test',
      REDIS_URL: 'redis://localhost:63799/1',
    },
  },
})
