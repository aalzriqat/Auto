import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { newContainedContext } from "../containedContext";

/**
 * SCRUM-455 PR 2: the wizard's last step on a single-car cash quote, with "Open cash deal" beside "Submit Sale", painted
 * under the app's own compiled `globals.css` in EN (LTR) and AR (RTL) at a 390px phone and a 1280px desktop.
 *
 * The markup is the real Step4QuoteSuccess rendered by its vitest suite (`writes the <locale> cash-deal strip`), inside
 * the SalesWizard card's own padding. Static: no queries, no click, no Next fonts; behaviour stays with the unit suite.
 * Asserted: both actions are painted inside the viewport without overlapping, nothing scrolls sideways, the Arabic page
 * computes `direction: rtl`, and a screenshot of each combination is written for a human to judge the rest.
 */
test("cash-deal button fits EN/AR phone and desktop", async ({ browser }, info) => {
  test.setTimeout(180_000);
  const root = resolve(__dirname, "../..");
  const directory = mkdtempSync(resolve(tmpdir(), "autoflow-cash-deal-paint-"));
  execFileSync(process.execPath, [resolve(root, "node_modules/vitest/vitest.mjs"), "run", "--maxWorkers=1",
    "components/sales/wizard/steps/Step4QuoteSuccess.test.tsx", "-t", "cash-deal strip"], {
    cwd: root, env: { ...process.env, STEP4_CASH_DEAL_VISUAL_FIXTURE_DIR: directory },
    stdio: "inherit", timeout: 120_000,
  });
  expect(readdirSync(directory).sort()).toEqual(["cash-deal-ar.html", "cash-deal-en.html"]);
  const here = createRequire(__filename);
  const entry = here.resolve("@tailwindcss/postcss");
  const tailwindModule = here(entry);
  const tailwind = typeof tailwindModule === "function" ? tailwindModule : tailwindModule.default;
  const postcss = here(createRequire(entry).resolve("postcss"));
  const input = resolve(root, "app/globals.css");
  const css = (await postcss([tailwind({ base: root })]).process(readFileSync(input, "utf8"), { from: input })).css;
  const labels = {
    en: { open: "Open cash deal", submit: "Submit Sale" },
    ar: { open: "فتح صفقة نقدية", submit: "إرسال البيع" },
  } as const;
  for (const locale of ["en", "ar"] as const) {
    for (const width of [390, 1280]) {
      const context = await newContainedContext(browser, { viewport: { width, height: 900 } });
      try {
        const page = await context.newPage();
        const strip = readFileSync(resolve(directory, `cash-deal-${locale}.html`), "utf8");
        await page.setContent(`<!doctype html><html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"><body>` +
          `<div class="min-h-[calc(100vh-8rem)] rounded-2xl border p-6 md:p-8">${strip}</div></body></html>`);
        await page.addStyleTag({ content: css });
        const open = page.getByRole("button", { name: labels[locale].open });
        const submit = page.getByRole("button", { name: labels[locale].submit });
        await expect(open).toBeVisible();
        await expect(submit).toBeVisible();
        const [openBox, submitBox] = [await open.boundingBox(), await submit.boundingBox()];
        if (!openBox || !submitBox) throw new Error("Action bounds unavailable");
        for (const box of [openBox, submitBox]) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        const overlap = !(openBox.x + openBox.width <= submitBox.x || submitBox.x + submitBox.width <= openBox.x ||
          openBox.y + openBox.height <= submitBox.y || submitBox.y + submitBox.height <= openBox.y);
        expect(overlap).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(await open.evaluate((node) => getComputedStyle(node).direction)).toBe(locale === "ar" ? "rtl" : "ltr");
        await page.screenshot({ path: info.outputPath(`cash-deal-${locale}-${width}.png`), fullPage: true, animations: "disabled" });
      } finally { await context.close(); }
    }
  }
});
