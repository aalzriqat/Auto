/**
 * SCRUM-1149 test fixture: the smallest real-format Vitest blob report, which the
 * mocked Vitest processes of the coverage runner tests leave where the runner
 * told them to write it, so that a finished slice has blobs to merge.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const vitestVersion = (): string =>
  JSON.parse(readFileSync(path.resolve(process.cwd(), "node_modules", "vitest", "package.json"), "utf8")).version;

/** The report array, the installed version, no files, no errors, an empty coverage map. */
export function leaveBlob(args: readonly string[], status: number | null): void {
  const arg = args.find((candidate) => candidate.startsWith("--outputFile.blob="));
  if (!arg || status !== 0) return;
  const file = arg.slice("--outputFile.blob=".length);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([["1", "2", "3", "4", 1, "5"], vitestVersion(), [], [], {}, {}]));
}