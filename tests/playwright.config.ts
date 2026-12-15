import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  retries: 0,
  workers: 1,
  reporter: "list",
  use: { browserName: "chromium", viewport: { width: 1280, height: 800 } },
});
