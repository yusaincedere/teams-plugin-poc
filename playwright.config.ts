import { defineConfig } from '@playwright/test';

const secure = process.env.POC_TEST_HTTPS === '1';
const port = 5174;
const executablePath = process.env.POC_CHROME_PATH;

export default defineConfig({
  testDir: 'tests/browser',
  use: {
    baseURL: `${secure ? 'https' : 'http'}://localhost:${port}`,
    browserName: 'chromium',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: {
    command: `npm run dev -- --port ${port}`,
    port,
    env: { POC_BROWSER_TEST_HTTP: secure ? '0' : '1' },
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
