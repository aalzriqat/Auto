import { capture } from "./capture.mjs";
import { verifyDashboard } from "./checks.mjs";
import { buildPreview } from "./build.mjs";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const mode = process.argv[2] || "after";
assert(["before", "after", "serve", "capture"].includes(mode));
const blind = mode === "capture";
if (blind)
  assert(
    process.argv[3] &&
      !process.argv[3].startsWith("--") &&
      (process.argv.length === 4 ||
        (process.argv.length === 5 && process.argv[4] === "--before")),
    "capture <out-dir> [--before]",
  );
const pinned = mode === "before" || (blind && process.argv[4] === "--before");
const root = resolve(
  process.env.DASHBOARD_OUTPUT || "C:/tmp/dashboard-redesign",
);
const out = blind ? resolve(process.argv[3]) : join(root, mode);
mkdirSync(out, { recursive: true });
const assets = blind
  ? join(root, "capture-cache", pinned ? "a" : "b")
  : join(out, "site");
mkdirSync(assets, { recursive: true });
const pagePath = "app/(dashboard)/[orgId]/dashboard/page.tsx";
const files = await buildPreview({
  assets,
  pinned,
  directory: "scripts/dashboard-preview",
  filesToPin: [
    pagePath,
    "components/dashboard/DashboardLiquidity.tsx",
    "lib/moneyDisplay.ts",
    "lib/i18n/domains/dashboard.ts",
    "components/layout/Sidebar.tsx",
    "components/layout/NavSections.tsx",
    "components/layout/TopNav.tsx",
    "components/ui/sheet.tsx",
  ],
});
if (mode === "serve") {
  const types = {
    html: "text/html",
    js: "text/javascript",
    css: "text/css",
    png: "image/png",
    woff2: "font/woff2",
  };
  createServer((req, res) => {
    const file = req.url.split("?")[0].slice(1) || "index.html";
    if (!files.includes(file)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", types[file.split(".").at(-1)]);
    res.end(readFileSync(join(assets, file)));
  }).listen(4178, "127.0.0.1", () => console.log("http://127.0.0.1:4178"));
} else {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e);
    });
    const url = pathToFileURL(join(assets, "index.html")).href;
    await capture(page, url, out, { blind, baseline: pinned });
    if (mode === "after") await verifyDashboard(page, url);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
