import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { newContainedContext } from "../containedContext";

/**
 * The collapsed phone chat bar is fixed to the bottom edge of EVERY page, so it
 * must not cover the page's last action. The markup comes from
 * `components/messages/MessengerPhoneBarVisualFixture.test.tsx` (real
 * FloatingMessenger and dictionaries inside the dashboard layout's real <main>
 * classes) and is painted under the app's own compiled `globals.css`.
 *
 * Asserted: with a chat collapsed, the page's primary action, scrolled to the end
 * of its container, does not overlap the bar and receives a real click; the bar's
 * own Resume control stays visible; no sideways scroll. EN and AR at 390px.
 */
const ROOT = resolve(__dirname, "../..");
const OUT_DIR = resolve(ROOT, "test-results/messenger-phone-bar-visual");
const FIXTURES = resolve(OUT_DIR, "fixtures");
const LOCALES = ["en", "ar"] as const;
let css = "";

test.beforeAll(async () => {
  mkdirSync(FIXTURES, { recursive: true });
  execFileSync(
    process.execPath,
    [
      resolve(ROOT, "node_modules/vitest/vitest.mjs"),
      "run",
      "components/messages/MessengerPhoneBarVisualFixture.test.tsx",
      "--maxWorkers=1",
    ],
    {
      cwd: ROOT,
      env: { ...process.env, MESSENGER_BAR_VISUAL_FIXTURE: "1", MESSENGER_BAR_VISUAL_FIXTURE_DIR: FIXTURES },
      stdio: "inherit",
    },
  );
  const here = createRequire(__filename);
  const tailwindEntry = here.resolve("@tailwindcss/postcss");
  const tailwindModule = here(tailwindEntry);
  const tailwind = typeof tailwindModule === "function" ? tailwindModule : tailwindModule.default;
  const postcss = here(createRequire(tailwindEntry).resolve("postcss"));
  const input = resolve(ROOT, "app/globals.css");
  css = (await postcss([tailwind({ base: ROOT })]).process(readFileSync(input, "utf8"), { from: input })).css;
  expect(css).toContain("--background");
});

for (const locale of LOCALES) {
  test(`a collapsed chat bar leaves the page's primary action clickable · ${locale} · 390px`, async ({ browser }) => {
    const context = await newContainedContext(browser, { viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      const source = resolve(FIXTURES, `collapsed-${locale}.html`);
      expect(existsSync(source), `bridge did not write ${source}`).toBe(true);
      const dir = locale === "ar" ? "rtl" : "ltr";
      const file = resolve(FIXTURES, `page-collapsed-${locale}.html`);
      writeFileSync(
        file,
        `<!doctype html><html dir="${dir}" lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="${locale === "ar" ? "font-cairo" : "font-inter"} antialiased">${readFileSync(source, "utf8")}</body></html>`,
      );
      await page.goto(`file:///${file.replace(/\\/g, "/")}`);

      const bar = page.locator(".mobile-chat-bar");
      await expect(bar, "the collapsed bar is shown").toBeVisible();
      const action = page.getByTestId("page-primary-action");
      await action.scrollIntoViewIfNeeded();
      // Scroll the page's own scroll container to its very end.
      await page.locator("main").evaluate((node) => node.scrollTo(0, node.scrollHeight));

      const [barBox, actionBox] = [await bar.boundingBox(), await action.boundingBox()];
      expect(barBox, "bar has a box").not.toBeNull();
      expect(actionBox, "action has a box").not.toBeNull();
      const overlaps =
        barBox!.x < actionBox!.x + actionBox!.width &&
        barBox!.x + barBox!.width > actionBox!.x &&
        barBox!.y < actionBox!.y + actionBox!.height &&
        barBox!.y + barBox!.height > actionBox!.y;
      expect(overlaps, "the chat bar does not cover the primary action").toBe(false);

      // A real click must land on the action (Playwright refuses a covered target).
      await page.evaluate(() => {
        document.querySelector('[data-testid="page-primary-action"]')!.addEventListener("click", () => {
          (window as unknown as { clicked: boolean }).clicked = true;
        });
      });
      await action.click({ timeout: 3000 });
      expect(await page.evaluate(() => (window as unknown as { clicked?: boolean }).clicked)).toBe(true);

      await expect(bar.getByRole("button").first(), "Resume stays visible").toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, "sideways scroll").toBeLessThanOrEqual(0);
      await page.screenshot({ path: resolve(OUT_DIR, `shot-collapsed-${locale}-390.png`), fullPage: true });
    } finally {
      await context.close();
    }
  });
}