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

/** The default `sort()` order (UTF-16 code units) as an explicit comparator: not `localeCompare`, which would reorder. */
export const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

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
const GLOB_OPEN = "import.meta.glob(";
const NEW_URL_OPEN = /new\s+URL\(/g;
// Comments are masked by one linear pass (maskComments) BEFORE these run, so the tokens of an import are separated
// by plain whitespace only: one `\s*`, never a nested or overlapping quantifier.
const GAP = String.raw`\s*`;
const FS_MODULE = new RegExp(String.raw`(?:from${GAP}|\bimport${GAP}(?:\(${GAP})?|\brequire${GAP}\(${GAP})["'](?:node:)?(?:fs|fs\/promises|child_process|worker_threads|module|glob|fast-glob|tinyglobby)["']`);
const OPAQUE_LOADER = [
  new RegExp(String.raw`\bimport${GAP}\(${GAP}(?:\x60(?:[^\x60$]|\$(?!\{))*\$\{|[^"\x27\x60\s)/])`), // import(x), import(`./${x}`); a `/` is a comment opener or masked away
  new RegExp(String.raw`\brequire${GAP}\(${GAP}[^"\x27\x60\s)/]`),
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

/** Index of the first `needle` at or after `from`, for ASCENDING `from` only; every search resumes where the last stopped, so a whole scan is O(n). */
function ascendingFinder(text, needle) {
  let last = -2;
  return (from) => {
    if (last === -1) return -1;
    if (last < from) last = text.indexOf(needle, from);
    return last;
  };
}

/**
 * What a code text can do beyond its imports. No backtracking-prone pattern: the two scans that used to look for a
 * closing `)` with `[^)]*` are single ascending passes, so a source with many `import.meta.glob(` and no `)` is linear.
 * @returns {{ reasons: Set<string>, harness: boolean }}
 */
function scanFlags(code, file, generated) {
  const reasons = new Set();
  if (FS_MODULE.test(code)) reasons.add("fs-or-process");
  if (OPAQUE_LOADER.some((re) => re.test(code))) reasons.add("opaque-loader");
  if (!generated && COMPUTED_CONVEX_REFERENCE.some((re) => re.test(code))) reasons.add("computed-convex-reference");
  const nextClose = ascendingFinder(code, ")");
  const nextUrl = ascendingFinder(code, "import.meta.url");
  for (const match of code.matchAll(NEW_URL_OPEN)) {
    const from = match.index + match[0].length;
    const url = nextUrl(from);
    const close = nextClose(from);
    if (url !== -1 && (close === -1 || url < close)) reasons.add("opaque-loader");
  }
  let harness = false;
  let from = 0;
  const nextGlobClose = ascendingFinder(code, ")"); // its own cursor: each finder is for one ascending sequence of queries
  for (;;) {
    const at = code.indexOf(GLOB_OPEN, from);
    if (at < 0) break;
    const argsStart = at + GLOB_OPEN.length;
    const close = nextGlobClose(argsStart);
    if (close === -1) break;
    if (isHarnessGlob(file, code.slice(argsStart, close))) harness = true;
    else reasons.add("opaque-loader");
    from = argsStart;
  }
  return { reasons, harness };
}

/**
 * Replaces every comment with one space in a single left-to-right pass (O(n), no regular expression). String and
 * template literals are skipped so `"//"` is not a comment, and a backslash escapes the next character (`/\/*\/` is a
 * regex literal, not an opener). An unterminated block comment or template makes the result `ambiguous`: the caller
 * marks the file ambient instead of guessing.
 * @param {string} source
 * @returns {{ text: string, ambiguous: boolean }}
 */
export function maskComments(source) {
  const n = source.length;
  const parts = [];
  let ambiguous = false;
  let segmentStart = 0;
  let i = 0;
  while (i < n) {
    const c = source[i];
    if (c === "\\") {
      i += 2;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      i = j < n && source[j] === c ? j + 1 : Math.min(j, n);
    } else if (c === "`") {
      let j = i + 1;
      while (j < n && source[j] !== "`") j += source[j] === "\\" ? 2 : 1;
      if (j >= n) ambiguous = true;
      i = Math.min(j + 1, n);
    } else if (c === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
      const lineComment = source[i + 1] === "/";
      const close = lineComment ? source.indexOf("\n", i + 2) : source.indexOf("*/", i + 2);
      if (close < 0 && !lineComment) ambiguous = true;
      const end = close < 0 ? n : lineComment ? close : close + 2;
      parts.push(source.slice(segmentStart, i), " ");
      i = end;
      segmentStart = end;
    } else {
      i++;
    }
  }
  parts.push(source.slice(segmentStart));
  return { text: parts.join(""), ambiguous };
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
    // Scanned on the raw source AND on the comment-masked source: masking can only ADD detections (a comment-spaced
    // import), so a masking mistake (a regex literal read as a comment) can never hide what the raw scan sees.
    const generated = file.startsWith("convex/_generated/");
    const masked = maskComments(source);
    if (masked.ambiguous) flag(file, "unparsed-source");
    let harness = false;
    for (const text of masked.text === source ? [source] : [source, masked.text]) {
      const found = scanFlags(stripCommentLines(text), file, generated);
      for (const reason of found.reasons) flag(file, reason);
      harness ||= found.harness;
    }
    // t.fetch(...) reaches convex/http.ts through the harness glob with no api reference.
    if (harness && /\.fetch\(/.test(source)) out.add("convex/http.ts");
  }

  const tests = [...fileSet].filter(isCensusTest).sort(compareCodeUnits);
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
