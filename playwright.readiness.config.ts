import { defineConfig, devices } from "@playwright/test";

/**
 * The synthetic readiness control: no web server, no Clerk session, no Convex.
 *
 * `playwright/role-audit/readiness-control.spec.ts` mounts synthetic DOM through `page.setContent` and a stubbed
 * `audit.invalid` origin, so it needs no application. The PR scenario runner executes it so the records bound to it
 * (audit-readiness-*) are judged at PR time instead of reporting BROWSER_REPLAY_NOT_EXECUTED (SCRUM-1057).
 *
 *   npx playwright test -c playwright.readiness.config.ts
 */
export default defineConfig({
  testDir: "./playwright/role-audit",
  testMatch: "readiness-control.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 60_000,
  outputDir: "test-results/readiness-control/artifacts",
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"],
    storageState: { cookies: [], origins: [] }, trace: "off", video: "off", screenshot: "off" } }],
});
