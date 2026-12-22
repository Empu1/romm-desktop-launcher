const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  use: {
    browserName: 'chromium',
    // Headless Chromium otherwise hides the very controls under test.
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
    screenshot: 'only-on-failure',
  },
});
