import { verifyDashboard } from "./checks.mjs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { chromium } from "playwright";
import tailwind from "@tailwindcss/postcss";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { build } = createRequire(
  require.resolve("vite/package.json", { paths: [require.resolve("vitest")] }),
)("esbuild");
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))(
  "postcss",
);
const mode = process.argv[2] || "after";
assert(["before", "after", "serve"].includes(mode));
const root = resolve(
  process.env.DASHBOARD_OUTPUT || "C:/tmp/dashboard-redesign",
);
const out = join(root, mode);
const assets = join(out, "site");
mkdirSync(assets, { recursive: true });
const sample = resolve("scripts/dashboard-preview/sample.jsx");
const pagePath = "app/(dashboard)/[orgId]/dashboard/page.tsx";
const baseline = "79daefe4ae4997280393d0321d05c0318b3f1b4b";
const original =
  mode === "before"
    ? execFileSync("git", ["show", baseline + ":" + pagePath], {
        encoding: "utf8",
      })
    : "";
const originalLiquidity =
  original &&
  execFileSync(
    "git",
    ["show", baseline + ":components/dashboard/DashboardLiquidity.tsx"],
    { encoding: "utf8" },
  );
await build({
  entryPoints: ["scripts/dashboard-preview/entry.jsx"],
  bundle: true,
  jsx: "automatic",
  outfile: join(assets, "app.js"),
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  alias: {
    "@": resolve("."),
    "convex/react": sample,
    "@/components/providers/OrgProvider": sample,
    "next/navigation": sample,
    "@sentry/nextjs": sample,
  },
  plugins: [
    {
      name: "preview",
      setup(b) {
        b.onResolve({ filter: /^next\/(link|image)$/ }, (args) => ({
          path: args.path,
          namespace: "preview",
        }));
        b.onLoad({ filter: /.*/, namespace: "preview" }, (args) => ({
          contents:
            "export { " +
            (args.path === "next/link" ? "Link" : "Image") +
            ' as default } from "./sample"',
          resolveDir: resolve("scripts/dashboard-preview"),
        }));
        if (originalLiquidity)
          b.onLoad({ filter: /DashboardLiquidity\.tsx$/ }, () => ({
            contents: originalLiquidity,
            loader: "tsx",
          }));
        if (original)
          b.onLoad({ filter: /dashboard[\\/]page\.tsx$/ }, () => ({
            contents: original,
            loader: "tsx",
          }));
      },
    },
  ],
});
const from = resolve("app/globals.css");
const styles = readFileSync(from, "utf8")
  .replace('"tailwindcss"', '"tailwindcss" source(none)')
  .replace(/@font-face\s*\{[^}]+\}/g, "");
mkdirSync("node_modules/.cache/dashboard-preview", { recursive: true });
writeFileSync(
  "node_modules/.cache/dashboard-preview/page.tsx",
  original ? original + "\n" + originalLiquidity : readFileSync(pagePath),
);
const sources = [
  "../components/dashboard",
  "../components/providers/LanguageProvider.tsx",
  "../components/ui",
  "../components/layout",
  "../scripts/dashboard-preview",
  "../node_modules/.cache/dashboard-preview/page.tsx",
];

const result = await postcss([tailwind()]).process(
  styles + sources.map((s) => '@source "' + s + '";').join("\n"),
  { from },
);
let fonts = "";
const files = ["index.html", "app.js", "app.css", "logo.png"];
for (const [name, file, range] of [
  ["Inter", "83afe278b6a6bb3c-s.p.2bn3s6zvc0dyp.woff2", "U+0000-00FF"],
  [
    "Cairo",
    "9ff27b8a0a8f3dc0-s.p.40_3w74kn95bo.woff2",
    "U+0600-06FF,U+0750-077F,U+08A0-08FF",
  ],
  ["Cairo", "d41831e24743a3c1-s.p.08tn9snzkmifr.woff2", "U+0000-00FF"],
]) {
  const src = join(
    process.env.DASHBOARD_FONTS || "E:/Auto/Auto/.next/static/media",
    file,
  );
  if (!existsSync(src)) {
    console.warn("Using system font fallback for", name);
    continue;
  }
  copyFileSync(src, join(assets, file));
  files.push(file);
  fonts +=
    "@font-face{font-family:" +
    name +
    ';font-weight:200 900;src:url("./' +
    file +
    '");unicode-range:' +
    range +
    "}";
}
writeFileSync(
  join(assets, "app.css"),
  result.css +
    fonts +
    ":root{--font-inter:Inter,Arial,sans-serif;--font-cairo:Cairo,Arial,sans-serif}",
);
copyFileSync("public/logo.png", join(assets, "logo.png"));
writeFileSync(
  join(assets, "index.html"),
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AutoFlow · Sample</title><link rel="stylesheet" href="./app.css"><body class="antialiased"><div id="root"></div><script src="./app.js"></script>',
);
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
    for (const [device, width, height] of [
      ["desktop", 1440, 900],
      ["phone", 390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      for (const lang of ["en", "ar"])
        for (const theme of ["light", "dark"]) {
          const key = [device, lang, theme].join("-");
          await page.goto(url + "?lang=" + lang + "&theme=" + theme);
          await page
            .locator('html[lang="' + lang + '"] main section')
            .first()
            .waitFor({ timeout: 4000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(mode === "before" ? 2000 : 250);
          console.log(
            key,
            await page.evaluate(() => [
              document.body.scrollWidth,
              document.body.scrollHeight,
            ]),
          );
          if (mode === "after")
            assert(
              await page.evaluate(
                () => document.body.scrollWidth <= innerWidth,
              ),
              key,
            );
          for (const fullPage of [false, true])
            await page.screenshot({
              path: join(out, key + (fullPage ? "-full" : "") + ".png"),
              fullPage,
              animations: "disabled",
            });
        }
    }
    if (mode === "after") await verifyDashboard(page, url);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
