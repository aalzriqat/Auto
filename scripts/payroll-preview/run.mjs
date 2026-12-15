import { buildPreview } from "../dashboard-preview/build.mjs";
import { chromium } from "playwright";
import { mkdirSync, copyFileSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const mode = process.argv[2] ?? "after";
const capture = mode === "capture";
assert(["before", "after", "capture"].includes(mode));
if (capture)
  assert(
    process.argv[3] &&
      (process.argv.length === 4 ||
        (process.argv.length === 5 && process.argv[4] === "--before")),
    "capture <dir> [--before]",
  );
const baseline = capture && process.argv[4] === "--before";
const manifest = "C:/tmp/payroll-hillclimb/evidence/redesign-v1/manifest.json";
const expected = capture ? JSON.parse(readFileSync(manifest, "utf8")) : [];
const pinned = mode === "before";
const root = resolve("C:/tmp/payroll-redesign"),
  out = capture ? resolve(process.argv[3]) : join(root, mode),
  assets = join(
    root,
    "site-" + (baseline ? "baseline" : capture ? "after" : mode),
  );
mkdirSync(out, { recursive: true });
const filesToPin = [
  "components/layout/TopNav.tsx",
  "app/(dashboard)/[orgId]/payroll/page.tsx",
  ...[
    "AdvanceStatusCell",
    "AdvanceOriginBadge",
    "PayrollBankPicker",
    "HeldCommissionsPanel",
  ].map((n) => "components/payroll/" + n + ".tsx"),
  "lib/i18n/domains/payroll.ts",
];
if (baseline)
  filesToPin.push(
    ...[
      "PayrollUI.tsx",
      "RunOverview.tsx",
      "RunReview.tsx",
      "Team.tsx",
      "usePayroll.ts",
    ].map((f) => "components/payroll/" + f),
  );
await buildPreview({
  assets,
  pinned: pinned || baseline,
  directory: "scripts/payroll-preview",
  filesToPin,
  revisions: baseline
    ? Object.fromEntries(filesToPin.map((f) => [f, "2b177a8ee"]))
    : { "components/layout/TopNav.tsx": "1b05517a9" },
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
          const key = [device, lang, theme, state].join("-");
          if (
            capture &&
            !expected.some(
              (entry) =>
                entry.file === key + ".png" &&
                entry.viewport === width + "x" + height &&
                entry.state === state &&
                entry.theme === theme &&
                entry.language === (ar ? "Arabic" : "English"),
            )
          )
            continue;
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
          if (
            !baseline &&
            !pinned &&
            ["draft", "approved", "advance"].includes(state)
          ) {
            const active = p.getByRole("dialog");
            await active.waitFor();
            assert(
              await active.evaluate((n) => n.scrollWidth <= n.clientWidth),
              state,
            );
          }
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
  if (capture) {
    assert.equal(expected.length, 16);
    assert.deepEqual(
      readdirSync(out)
        .filter((f) => f !== "manifest.json")
        .sort(),
      expected.map((e) => e.file).sort(),
    );
    copyFileSync(manifest, join(out, "manifest.json"));
  }
} finally {
  await browser.close();
}
