import { buildPreview } from "../dashboard-preview/build.mjs";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const mode = process.argv[2] ?? "after";
assert(["before", "after"].includes(mode));
const pinned = mode === "before";
const root = resolve("C:/tmp/payroll-redesign"),
  out = join(root, mode),
  assets = join(root, "site-" + mode);
mkdirSync(out, { recursive: true });
await buildPreview({
  assets,
  pinned,
  directory: "scripts/payroll-preview",
  // The approved dashboard shell immediately before payroll gained its own heading.
  revisions: { "components/layout/TopNav.tsx": "1b05517a9" },
  filesToPin: [
    "components/layout/TopNav.tsx",
    "app/(dashboard)/[orgId]/payroll/page.tsx",
    ...[
      "AdvanceStatusCell",
      "AdvanceOriginBadge",
      "PayrollBankPicker",
      "HeldCommissionsPanel",
    ].map((n) => "components/payroll/" + n + ".tsx"),
    "lib/i18n/domains/payroll.ts",
  ],
});
const url = pathToFileURL(join(assets, "index.html")).href;
const browser = await chromium.launch();
try {
  const p = await browser.newPage({ reducedMotion: "reduce" });
  p.setDefaultTimeout(4500);
  const errors = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  for (const [device, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ]) {
    await p.setViewportSize({ width, height });
    for (const lang of ["en", "ar"])
      for (const theme of ["light", "dark"]) {
        const ar = lang === "ar";
        for (const state of [
          "overview",
          "draft",
          "approved",
          "advance",
          "empty",
        ]) {
          await p.goto(
            url + "?lang=" + lang + "&theme=" + theme + "&state=" + state,
          );
          await p.locator("html[lang=" + lang + "] main h1").waitFor();
          await p.evaluate(() => document.fonts.ready);
          const main = p.locator("main");
          if (state === "draft" || state === "approved") {
            if (pinned) {
              await main
                .locator("table")
                .nth(2)
                .locator("tbody button")
                .first()
                .click();
              await main
                .locator("table")
                .nth(2)
                .locator("tbody tr")
                .first()
                .evaluate((n) => n.scrollIntoView({ block: "center" }));
            } else await main.locator("[data-open-run]").first().click();
          }
          if (state === "advance") {
            if (!pinned) await main.locator("[data-new-advance]").click();
            const form = pinned
              ? main
                  .locator("div.space-y-4")
                  .filter({ has: p.locator('[aria-haspopup="listbox"]') })
                  .last()
              : p.getByRole("dialog");
            await form
              .locator('button[aria-haspopup="listbox"]')
              .first()
              .click();
            await p.getByRole("option").first().click();
            await form.locator("input[type=number]").first().fill("175");
            if (pinned)
              await form.evaluate((n) => n.scrollIntoView({ block: "center" }));
          }
          await p.mouse.move(0, 0);
          await p.waitForTimeout(310);
          await p.evaluate(() => document.fonts.ready);
          assert(
            await p.evaluate(
              (font) =>
                getComputedStyle(document.body).fontFamily.startsWith(font) &&
                [...document.fonts].some(
                  (f) => f.family === font && f.status === "loaded",
                ),
              ar ? "Cairo" : "Inter",
            ),
          );
          if (!pinned && ["draft", "approved", "advance"].includes(state)) {
            const active = p.getByRole("dialog");
            await active.waitFor();
            assert(
              await active.evaluate((n) => n.scrollWidth <= n.clientWidth),
              state,
            );
          }
          const key = [device, lang, theme, state].join("-");
          if (!pinned)
            assert(
              await p.evaluate(() => document.body.scrollWidth <= innerWidth),
              key,
            );
          await p.screenshot({
            path: join(out, key + ".png"),
            animations: "disabled",
          });
          console.log(key);
        }
      }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
