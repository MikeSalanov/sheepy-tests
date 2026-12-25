import { defineConfig } from '@playwright/test';
import { env } from './src/config/env.ts';

export default defineConfig({
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'test-results/junit.xml' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
  },
  webServer: env.isMock
    ? {
        command: 'node src/mocks/sheepy-mock/server.ts',
        url: `${env.mockBaseUrl}/__mock/health`,
        reuseExistingServer: false,
        env: { SHEEPY_MOCK_PORT: String(env.mockPort), SHEEPY_MOCK_WEBHOOK_RETRY_MS: '150,300,600' },
        stdout: 'ignore',
        stderr: 'pipe',
      }
    : undefined,
  projects: [
    { name: 'unit', testDir: './tests/unit' },
    { name: 'contract', testDir: './tests/api/contract' },
    { name: 'api', testDir: './tests/api/mock' },
    { name: 'live', testDir: './tests/api/live', retries: 0, workers: 1 },
  ],
});
