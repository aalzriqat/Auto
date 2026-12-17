/**
 * SCRUM-1149 test fixture: the smallest real-format Vitest blob report, which the
 * mocked Vitest processes of the coverage runner tests leave where the runner
 * told them to write it, so that a finished slice has blobs to merge.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const vitestVersion = (): string =>
  JSON.parse(readFileSync(path.resolve(process.cwd(), "node_modules", "vitest", "package.json"), "utf8")).version;

/** The `flatted` encoding of the blob reporter: every object, array and string becomes an index string. */
export function flatten(root: unknown): string {
  const flat: unknown[] = [];
  const known = new Map<unknown, string>();
  const add = (value: unknown): string => {
    const existing = known.get(value);
    if (existing !== undefined) return existing;
    const index = String(flat.length);
    flat.push(null);
    known.set(value, index);
    if (typeof value === "string") {
      flat[Number(index)] = value;
      return index;
    }
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      (copy as Record<string, unknown>)[key] = (child !== null && typeof child === "object") || typeof child === "string" ? add(child) : child;
    }
    flat[Number(index)] = copy;
    return index;
  };
  add(root);
  return JSON.stringify(flat);
}

const loc = { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } };

/** One well-formed, fully covered file: a blob whose process ran tests must measure at least one file. */
export const fixtureCoverage = () => ({
  "/fixture/a.ts": { path: "/fixture/a.ts", statementMap: { "0": loc }, fnMap: {}, branchMap: {}, s: { "0": 1 }, f: {}, b: {} },
});

/** The report array, the installed version, one test file, no errors, one covered file. */
export function leaveBlob(args: readonly string[], status: number | null): void {
  const arg = args.find((candidate) => candidate.startsWith("--outputFile.blob="));
  if (!arg || status !== 0) return;
  const file = arg.slice("--outputFile.blob=".length);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, flatten([vitestVersion(), [{ name: "fixture.test.ts" }], [], fixtureCoverage(), 1, {}]));
}

export type Json = Record<string, unknown>;

/** One file with `hits.length` statements, one function and one two-way branch. */
export function fileCoverage(file: string, hits: number[], fn = hits[0] ?? 0, branch: number[] = [hits[0] ?? 0, 0]): Json {
  const loc = (line: number) => ({ start: { line, column: 0 }, end: { line, column: 10 } });
  return {
    path: file,
    statementMap: Object.fromEntries(hits.map((_, index) => [String(index), loc(index + 1)])),
    fnMap: { "0": { name: "f", decl: loc(1), loc: loc(1), line: 1 } },
    branchMap: { "0": { loc: loc(1), type: "if", locations: [loc(1), loc(2)], line: 1 } },
    s: Object.fromEntries(hits.map((count, index) => [String(index), count])),
    f: { "0": fn },
    b: { "0": branch },
  };
}

export const mapOf = (...files: Json[]): Json => Object.fromEntries(files.map((file) => [file.path as string, file]));

/** A blob report around `coverage`: a cyclic task graph the decoder must never walk, and the installed version unless overridden. */
export function blobText(coverage: Json | null | undefined, over: { version?: string; errors?: unknown[]; testFiles?: number } = {}): string {
  const task: Record<string, unknown> = { id: "t", name: "task" };
  task.file = task;
  return flatten([over.version ?? vitestVersion(), over.testFiles === 0 ? [] : [task], over.errors ?? [], coverage, 1234.5, { project: { external: [] } }]);
}
