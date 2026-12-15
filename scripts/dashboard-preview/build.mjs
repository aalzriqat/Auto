import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import tailwind from "@tailwindcss/postcss";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { build } = createRequire(
  require.resolve("vite/package.json", { paths: [require.resolve("vitest")] }),
)("esbuild");
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))(
  "postcss",
);
export async function buildPreview({
  assets,
  pinned,
  filesToPin,
  revisions = {},
  directory,
}) {
  mkdirSync(assets, { recursive: true });
  const sample = resolve(directory, "sample.jsx");
  const baseline = "79daefe4ae4997280393d0321d05c0318b3f1b4b";
  const originals = new Map();
  const loaded = new Set();
  if (pinned)
    for (const file of filesToPin) {
      originals.set(
        resolve(file),
        execFileSync(
          "git",
          ["show", (revisions[file] ?? baseline) + ":" + file],
          {
            encoding: "utf8",
          },
        ),
      );
    }
  const bundle = await build({
    metafile: true,
    entryPoints: [directory + "/entry.jsx"],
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
      "@clerk/nextjs": sample,
      "@/components/search/GlobalSearchModal": sample,
      "@/components/messages/MessengerContext": sample,
      "@/components/feedback/feedbackWidgetStore": sample,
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
            resolveDir: resolve(directory),
          }));
          if (pinned)
            b.onLoad({ filter: /\.tsx?$/ }, ({ path }) => {
              const contents = originals.get(path);
              if (contents !== undefined) {
                loaded.add(path);
                return {
                  contents,
                  loader: path.endsWith(".tsx") ? "tsx" : "ts",
                };
              }
            });
        },
      },
    ],
  });
  assert.deepEqual(
    loaded,
    new Set(originals.keys()),
    "Expected all pinned modules in the preview",
  );
  const from = resolve("app/globals.css");
  const styles = readFileSync(from, "utf8")
    .replace('"tailwindcss"', '"tailwindcss" source(none)')
    .replace(/@font-face\s*\{[^}]+\}/g, "");
  // Generate utilities from the same inputs esbuild actually bundled.
  const cache = "node_modules/.cache/" + directory + "/" + (pinned ? "a" : "b");
  mkdirSync(cache, { recursive: true });
  const source = Object.keys(bundle.metafile.inputs)
    .filter((file) => /^(app|components|lib|scripts)\/.*\.[jt]sx?$/.test(file))
    .map((file) => originals.get(resolve(file)) ?? readFileSync(file, "utf8"))
    .join("\n");
  writeFileSync(cache + "/sources.tsx", source + "\nfont-cairo antialiased");
  const sources = ["../" + cache + "/sources.tsx"];
  const result = await postcss([tailwind()]).process(
    styles + sources.map((s) => '@source "' + s + '";').join("\n"),
    { from },
  );
  // Reuse Next's generated faces, fallback metrics and variable classes.
  const media = resolve(
    process.env.DASHBOARD_FONTS || "E:/Auto/Auto/.next/static/media",
  );
  const chunks = join(media, "../chunks");
  const files = ["icon.png", "index.html", "app.js", "app.css", "logo.png"];
  const variables = new Map();
  const faces = new Set();
  for (const chunk of readdirSync(chunks).filter((name) =>
    name.endsWith(".css"),
  )) {
    const css = readFileSync(join(chunks, chunk), "utf8");
    if (!css.includes("__variable")) continue;
    const sheet = postcss.parse(css);
    sheet.walkRules((rule) => {
      if (!rule.selector.endsWith("__variable")) return;
      rule.walkDecls(
        /^--font-(inter|cairo|ibm-plex-sans-arabic|montserrat|playfair-display)$/,
        (decl) => {
          variables.set(decl.prop, rule);
        },
      );
    });
    sheet.walkAtRules("font-face", (face) => {
      if (
        !/font-family:\s*["']?(Cairo|Inter|IBM Plex Sans Arabic|Montserrat|Playfair Display)\b/.test(
          face.toString(),
        )
      )
        return;
      faces.add(
        face.toString().replace(/\.\.\/media\/([\w.-]+\.woff2)/g, (_, file) => {
          copyFileSync(join(media, file), join(assets, file));
          files.push(file);
          return "./" + file;
        }),
      );
    });
  }
  assert.equal(
    variables.size,
    5,
    "Set DASHBOARD_FONTS to an AutoFlow build's static/media directory",
  );
  const body = [...variables.values()]
    .map((rule) => rule.selector.slice(1))
    .join(" ");
  writeFileSync(
    join(assets, "app.css"),
    result.css + [...faces, ...variables.values()].join("\n"),
  );
  copyFileSync("public/icon.png", join(assets, "icon.png"));
  copyFileSync("public/logo.png", join(assets, "logo.png"));
  writeFileSync(
    join(assets, "index.html"),
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AutoFlow · Sample</title><link rel="stylesheet" href="./app.css"><body class="' +
      body +
      ' font-cairo antialiased"><div id="root"></div><script src="./app.js"></script>',
  );
  return files;
}
