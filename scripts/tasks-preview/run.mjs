import { buildPreview } from "../dashboard-preview/build.mjs";
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const mode = process.argv[2],
  pinned = mode === "before" || process.argv.includes("--before");
assert(["before", "after", "capture"].includes(mode));
if (mode === "capture") assert(process.argv[3], "capture <dir> [--before]");
const root = "C:/tmp/tasks-hillclimb",
  out =
    mode === "capture"
      ? resolve(process.argv[3])
      : join(root, "evidence", pinned ? "original" : "redesign-v1"),
  assets = join(root, pinned ? "site-before" : "site-after");
mkdirSync(out, { recursive: true });
const filesToPin = [
  "app/(dashboard)/[orgId]/tasks/page.tsx",
  "components/tasks/TaskDialog.tsx",
  "components/tasks/TaskHistoryDialog.tsx",
  "components/customers/CustomerDetailsDialog.tsx",
  "lib/i18n/domains/sales/salesOperations.ts",
];
await buildPreview({
  directory: "scripts/tasks-preview",
  assets,
  pinned,
  filesToPin,
  revisions: Object.fromEntries(
    filesToPin.map((f) => [f, "911f7689e278f1f14c4c4dfedb86b3cfabc5f645"]),
  ),
});
const url = pathToFileURL(join(assets, "index.html")).href;
const browser = await chromium.launch();
const manifest = [],
  errors = [];
try {
  const p = await browser.newPage({ reducedMotion: "reduce" });
  p.setDefaultTimeout(6500);
  p.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(e.message);
  });
  for (const [device, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ]) {
    await p.setViewportSize({ width, height });
    for (const lang of ["en", "ar"])
      for (const theme of ["light", "dark"])
        for (const state of [
          "list",
          (lang === "en") === (theme === "light") ? "schedule" : "empty",
        ]) {
          const file = [device, lang, theme, state].join("-") + ".png";
          // A previous scheduling click must not leave the header action hovered.
          await p.mouse.move(0, 0);
          await p.goto(
            url + "?lang=" + lang + "&theme=" + theme + "&state=" + state,
          );
          const add = p
            .locator("main")
            .getByRole("button", {
              name: lang === "en" ? /^Schedule (a task|Task)$/ : "جدولة مهمة",
              exact: true,
            })
            .first();
          await add.waitFor();
          if (state === "schedule") {
            await add.click();
            await p.getByRole("dialog").locator("form").waitFor();
          }
          await p.evaluate(async () => {
            await document.fonts.ready;
            await new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
          });
          await p.screenshot({ path: join(out, file), animations: "disabled" });
          manifest.push({
            file,
            state,
            language: lang === "ar" ? "Arabic" : "English",
            theme,
            viewport: width + "x" + height,
            shows: {
              list: "Task list",
              empty: "Empty task list",
              schedule: "Schedule a task",
            }[state],
          });
          console.log(file);
        }
  }
  assert.deepEqual(errors, []);
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
} finally {
  await browser.close();
}
