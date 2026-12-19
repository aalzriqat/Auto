/**
 * SCRUM-1149: the acceptance gate of a slice's blobs is Vitest itself.
 *
 * The aggregator no longer runs `vitest --merge-reports` over all 259 blobs. To keep
 * "a blob is accepted if and only if `--merge-reports` accepts it" true for every
 * field, including ones nobody listed, the slice runs the real installed
 * `vitest --merge-reports <this slice's blob directory>` (coverage off, so it only
 * does what `readBlobs`, the module graph restore and the task replay do) BEFORE its
 * blobs are turned into a slice map. A non-zero exit refuses the slice and prints
 * Vitest's own output. Four earlier rounds of a hand-written copy of those rules each
 * missed one more field; see docs/adr/2026-12-17-scrum1149-lcov-aggregate.md.
 *
 * Fail closed: a missing Vitest, a Vitest that is not the version the lockfile pins,
 * a process that cannot be spawned, a signal and any non-zero status all refuse.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** The Vitest version the lockfile resolves (exactly one `vitest@<version>:` package entry). */
export function lockedVitestVersion(root) {
  const lock = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  const versions = [...lock.matchAll(/^ {2}vitest@(\d[^:(\s]*):/gm)].map((match) => match[1]);
  if (versions.length !== 1) throw new Error(`pnpm-lock.yaml resolves ${versions.length} Vitest versions (${versions.join(", ") || "none"}); the gate needs exactly one.`);
  return versions[0];
}

/**
 * @param {{ root: string, blobDir: string, label?: string, node?: string, project?: string, extraArgs?: string[] }} options
 *   `root` holds node_modules and the lockfile; `project` is the Vitest root (default `root`; a test points it at a
 *   fixture project). `node` is the interpreter to spawn (default: this one); a test points it at nothing to prove a
 *   spawn failure refuses. `extraArgs` exists for local timing on blobs from another machine and is never set by the runner.
 */
export function assertVitestAccepts({ root, blobDir, label = blobDir, node = process.execPath, project = root, extraArgs = [] }) {
  const bin = path.join(root, "node_modules", "vitest", "vitest.mjs");
  const packageJson = path.join(root, "node_modules", "vitest", "package.json");
  if (!existsSync(bin) || !existsSync(packageJson)) throw new Error(`Vitest is not installed at ${bin}; refusing the blobs of ${label} unchecked.`);
  const installed = JSON.parse(readFileSync(packageJson, "utf8")).version;
  const locked = lockedVitestVersion(root);
  if (installed !== locked) throw new Error(`Installed Vitest ${installed} is not the version pnpm-lock.yaml pins (${locked}); refusing the blobs of ${label}.`);

  const env = { ...process.env, NODE_ENV: "test" };
  for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_V8_COVERAGE") delete env[key];
  const result = spawnSync(node, [bin, `--merge-reports=${blobDir}`, "--coverage.enabled=false", "--reporter=dot", "--root", project, ...extraArgs], {
    cwd: project,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result?.error || result?.status !== 0) {
    const output = `${result?.stdout ?? ""}${result?.stderr ?? ""}`.trim().split("\n").slice(-60).join("\n");
    process.stderr.write(`${output}\n`);
    const why = result?.error ? `could not run (${result.error.message})` : `exited ${String(result?.status)}${result?.signal ? ` on ${result.signal}` : ""}`;
    throw new Error(`vitest --merge-reports ${why} on the blobs of ${label}; refusing the slice.`);
  }
}
