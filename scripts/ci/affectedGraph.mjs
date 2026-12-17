/**
 * SCRUM-1149 phase 2(c): the static graph behind the `affected` unit-test
 * selection (docs/adr/2026-12-17-scrum1149-affected-unit-tests.md, section 1).
 *
 * Pure: `buildGraph(files)` takes `{ path, source }` records and returns the
 * reverse closure map (file -> the tests whose import closure contains it) plus
 * the tests that can reach the repository by another road ("ambient").
 *
 * Dependency-free on purpose: the `unit-plan` job installs nothing, so the scan
 * is regular expressions over source text, not the TypeScript compiler. A regex
 * scan can only OVER-approximate here. Any quoted string that looks like a
 * relative or `@/` path is an edge, whether or not it is a real import.
 * `vitest related` is not used: its graph follows the convex-test glob and runs
 * out of heap on this repository (ADR section 1).
 *
 * Edges: relative and `@/` specifiers; convex references `api.a.b.fn`,
 * `internal.a.b.fn`, `anyApi...` and `"module:fn"` strings, which name
 * `convex/a.ts`, `convex/a/b.ts` and so on. The convex-test glob
 * `import.meta.glob("./**\/*.*s")` is NOT an edge: a convex module runs in a
 * test only when something references one of its functions.
 */
import path from "node:path";

const EXCLUDED_ROOTS = /^(?:apps|packages|\.claude|out|build|\.next)\//;
const IN_NODE_MODULES = /(?:^|\/)node_modules\//;
const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mjs", ".js", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js"];

/** Vitest's own include and exclude (vitest.config.ts): `**\/*.test.ts(x)` outside apps/, packages/, .claude/. */
export function isCensusTest(file) {
  return /\.test\.tsx?$/.test(file) && !EXCLUDED_ROOTS.test(file) && !IN_NODE_MODULES.test(file);
}

/** Paths outside the unit-test graph (vitest excludes them), so a change there is not understood. */
export const isOutsideGraph = (file) => EXCLUDED_ROOTS.test(file) || IN_NODE_MODULES.test(file);

// A quoted path-like string. No `$`: a template with `${` is not a literal and is flagged opaque below.
const LOCAL_SPECIFIER = /(["'`])((?:\.{1,2}\/|@\/)[^"'`\\\n$]*)\1/g;
const CONVEX_REFERENCE = /\b(?:api|internal|anyApi)\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)/g;
const CONVEX_STRING_REFERENCE = /(["'`])([A-Za-z0-9_/]+):([A-Za-z0-9_]+)\1/g;
const GLOB_CALL = /import\.meta\.glob\(([^)]*)\)/g;
// Comments are masked by one linear pass (maskComments) BEFORE these run, so the tokens of an import are separated
// by plain whitespace only: one `\s*`, never a nested or overlapping quantifier.
const GAP = String.raw`\s*`;
const FS_MODULE = new RegExp(String.raw`(?:from${GAP}|\bimport${GAP}(?:\(${GAP})?|\brequire${GAP}\(${GAP})["'](?:node:)?(?:fs|fs\/promises|child_process|worker_threads|module|glob|fast-glob|tinyglobby)["']`);
const OPAQUE_LOADER = [
  new RegExp(String.raw`\bimport${GAP}\(${GAP}(?:\x60(?:[^\x60$]|\$(?!\{))*\$\{|[^"\x27\x60\s)])`), // import(x), import(`./${x}`)
  new RegExp(String.raw`\brequire${GAP}\(${GAP}[^"\x27\x60\s)]`),
  /new\s+URL\([^)]*import\.meta\.url/,
  /\?raw["'`]/,
  /\bcreateRequire\b|\brequire\.resolve\b/,
];
const COMPUTED_CONVEX_REFERENCE = [
  /\b(?:api|internal|anyApi)\s*\[/,
  /\b(?:api|internal)\s+as\s+\w+/,
  /=\s*(?:api|internal|anyApi)\s*[;,)]/,
  /\}\s*=\s*(?:api|internal|anyApi)\b/,
];

/** `import.meta.glob("<dir>/**\/*.*s")` (or `*.ts`) over convex/ or a convex package, with no options: the convex-test module loader. */
function isHarnessGlob(from, args) {
  const literal = /^\s*(["'])([^"']+)\1\s*,?\s*$/.exec(args);
  if (!literal) return false;
  const base = literal[2].replace(/\/?\*\*\\?\/\*\.(?:\*s|ts)$/, "");
  if (base === literal[2]) return false;
  const dir = path.posix.normalize(path.posix.join(path.posix.dirname(from), base || "."));
  // The component globs of test-utils/convexTest.ts read package sources, which only the lockfile changes (a forced full run).
  return dir === "convex" || dir.startsWith("convex/") || dir.startsWith("node_modules/@convex-dev/");
}

/**
 * Replaces every comment with one space in a single left-to-right pass (O(n), no regular expression). String and
 * template literals are skipped so `"//"` is not a comment; a quote inside a regex literal can only make a string
 * run to the end of its line. An unterminated block comment runs to the end of the file.
 * @param {string} source
 */
export function maskComments(source) {
  const n = source.length;
  const parts = [];
  let segmentStart = 0;
  let i = 0;
  while (i < n) {
    const c = source[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      i = j < n && source[j] === c ? j + 1 : Math.min(j, n);
    } else if (c === "`") {
      let j = i + 1;
      while (j < n && source[j] !== "`") j += source[j] === "\\" ? 2 : 1;
      i = Math.min(j + 1, n);
    } else if (c === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
      const lineComment = source[i + 1] === "/";
      const close = lineComment ? source.indexOf("\n", i + 2) : source.indexOf("*/", i + 2);
      const end = close < 0 ? n : lineComment ? close : close + 2;
      parts.push(source.slice(segmentStart, i), " ");
      i = end;
      segmentStart = end;
    } else {
      i++;
    }
  }
  parts.push(source.slice(segmentStart));
  return parts.join("");
}

/** Drops lines that are only a comment (`//`, `/*`, ` * `) and type-only imports: enough to ignore prose that quotes an API, never enough to hide code. */
function stripCommentLines(source) {
  return source.split("\n").filter((line) => !/^\s*(?:\/\/|\/\*|\*|import\s+type\s)/.test(line)).join("\n");
}

function specifierCandidates(from, specifier) {
  const raw = specifier.startsWith("@/") ? specifier.slice(2) : path.posix.join(path.posix.dirname(from), specifier);
  const base = path.posix.normalize(raw).replace(/\/+$/, "");
  if (base === ".." || base.startsWith("../") || base === "") return [];
  const stripped = base.replace(/\.(?:m|c)?js$/, "");
  const bases = stripped === base ? [base] : [base, stripped];
  return bases.flatMap((b) => RESOLVE_SUFFIXES.map((suffix) => b + suffix));
}

/**
 * `api.a.b.fn` names convex/a.ts, convex/a/b.ts and convex/a/b/fn.ts. Every prefix is an edge
 * whether or not the file exists: a reference to a module that was deleted still selects its callers.
 */
function convexTargets(reference) {
  const segments = reference.split(".");
  return segments.map((_, index) => `convex/${segments.slice(0, index + 1).join("/")}.ts`);
}

/**
 * @param {{ path: string, source: string }[]} files every tracked file; `source` is "" for a file that is not code
 * @param {{ deadline?: number }} [options] wall-clock bound (ms since epoch); exceeding it throws, and the caller reports full
 */
export function buildGraph(files, { deadline = Number.POSITIVE_INFINITY } = {}) {
  const checkDeadline = () => {
    if (Date.now() > deadline) throw new Error("affected graph exceeded its time budget");
  };
  const fileSet = new Set(files.map((f) => f.path).filter((p) => !isOutsideGraph(p)));
  /** @type {Map<string, Set<string>>} */
  const edges = new Map();
  /** @type {Map<string, Set<string>>} reasons a file reaches the repository by another road */
  const flags = new Map();
  const flag = (file, reason) => {
    if (!flags.has(file)) flags.set(file, new Set());
    flags.get(file).add(reason);
  };

  for (const { path: file, source } of files) {
    checkDeadline();
    if (isOutsideGraph(file)) continue;
    const out = new Set();
    edges.set(file, out);
    if (!CODE_FILE.test(file) || source === "") continue;

    for (const match of source.matchAll(LOCAL_SPECIFIER)) {
      const candidates = specifierCandidates(file, match[2]);
      const found = candidates.find((c) => fileSet.has(c));
      // An unresolved specifier keeps every candidate as a dangling edge, so deleting
      // the file it used to name still selects the files that named it.
      for (const target of found ? [found] : candidates) out.add(target);
    }
    for (const match of source.matchAll(CONVEX_REFERENCE)) for (const t of convexTargets(match[1])) out.add(t);
    for (const match of source.matchAll(CONVEX_STRING_REFERENCE)) out.add(`convex/${match[2]}.ts`);

    // Flags read code only (a comment line cannot load anything). The generated api file IS the reference machinery.
    const code = stripCommentLines(maskComments(source));
    const generated = file.startsWith("convex/_generated/");
    if (FS_MODULE.test(code)) flag(file, "fs-or-process");
    if (OPAQUE_LOADER.some((re) => re.test(code))) flag(file, "opaque-loader");
    if (!generated && COMPUTED_CONVEX_REFERENCE.some((re) => re.test(code))) flag(file, "computed-convex-reference");
    let harness = false;
    for (const match of code.matchAll(GLOB_CALL)) {
      if (isHarnessGlob(file, match[1])) harness = true;
      else flag(file, "opaque-loader");
    }
    // t.fetch(...) reaches convex/http.ts through the harness glob with no api reference.
    if (harness && /\.fetch\(/.test(source)) out.add("convex/http.ts");
  }

  const tests = [...fileSet].filter(isCensusTest).sort();
  /** @type {Map<string, Set<string>>} */
  const reverse = new Map();
  /** @type {Map<string, string[]>} */
  const ambient = new Map();
  for (const test of tests) {
    checkDeadline();
    const seen = new Set([test]);
    const stack = [test];
    const why = [];
    while (stack.length > 0) {
      const node = stack.pop();
      for (const reason of flags.get(node) ?? []) if (why.length < 3) why.push(`${reason}:${node}`);
      for (const next of edges.get(node) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    for (const node of seen) {
      if (!reverse.has(node)) reverse.set(node, new Set());
      reverse.get(node).add(test);
    }
    if (why.length > 0) ambient.set(test, why);
  }
  return { fileSet, edges, flags, tests, reverse, ambient };
}
