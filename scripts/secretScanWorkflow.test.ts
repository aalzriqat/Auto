/**
 * SCRUM-753: secret-scan runs the open-source gitleaks CLI (MIT), which needs no license key, instead of
 * gitleaks/gitleaks-action (license required for organization-owned repositories). The release is pinned by version and
 * by the sha256 of its tarball (from the release's published gitleaks_8.24.3_checksums.txt).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8").replace(/\r/g, "");
const start = workflow.indexOf("\n  secret-scan:\n");
const rest = workflow.slice(start + 1);
const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
const job = next < 0 ? rest : rest.slice(0, next + 1);

describe("secret-scan job (SCRUM-753)", () => {
  it("is still the required secret-scan job on ubuntu-latest with a full-history checkout", () => {
    expect(start).toBeGreaterThan(0);
    expect(job).toMatch(/^ {2}secret-scan:\n {4}runs-on: ubuntu-latest\n/);
    expect(job).toMatch(/fetch-depth: 0/);
    expect(job).toMatch(/persist-credentials: false/);
  });

  it("does not use gitleaks-action and needs no license", () => {
    expect(job).not.toMatch(/gitleaks-action/);
    expect(job).not.toMatch(/GITLEAKS_LICENSE/);
    expect(workflow).not.toMatch(/gitleaks-action/);
  });

  it("downloads the pinned release from github.com and verifies the published sha256 before extracting", () => {
    expect(job).toContain("GITLEAKS_VERSION: 8.24.3");
    expect(job).toContain("GITLEAKS_SHA256: 9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c");
    expect(job).toContain("https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz");
    const verify = job.indexOf("sha256sum --check --strict");
    const extract = job.indexOf("tar -xzf");
    expect(verify).toBeGreaterThan(0);
    expect(extract).toBeGreaterThan(verify);
  });

  it("keeps --redact, a nonzero exit on findings and the repository's own config (no ignore entry added)", () => {
    expect(job).toContain("--redact");
    expect(job).toContain("--exit-code=2");
    expect(job).not.toMatch(/--config|--gitleaks-ignore-path|--baseline-path|gitleaksignore/);
  });

  it("takes its range from the ported module and the event file, with no range logic or payload in the step", () => {
    const scanStep = job.slice(job.indexOf("- name: Secret scan"));
    expect(scanStep).toContain("node scripts/ci/gitleaksScanRange.mjs");
    expect(scanStep).not.toMatch(/PUSH_COMMITS|toJSON|github\.event\.commits|--first-parent|git cat-file/);
    expect(scanStep).not.toMatch(/^\s+env:/m);
  });});

// ---- Behaviour: the two step scripts are extracted from test.yml and executed under bash with stubs. ----
type Step = { name?: string; run?: string; env?: Record<string, string> };
const steps = (parse(workflow) as { jobs: Record<string, { steps: Step[] }> }).jobs["secret-scan"].steps;
const installStep = steps.find((s) => s.name?.startsWith("Install gitleaks")) as Step;
const scanStep = steps.find((s) => s.name === "Secret scan") as Step;
const BASH = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "secret-scan-"));
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));
const fwd = (p: string) => p.replace(/\\/g, "/");
const sh = (cmd: string, cwd: string, env: NodeJS.ProcessEnv = process.env) =>
  spawnSync(BASH, ["-c", cmd], { cwd, env, encoding: "utf8" });

// A real repository for `git cat-file`, plus a tarball holding a stub gitleaks that records its arguments.
const repo = path.join(work, "repo");
fs.mkdirSync(repo);
sh("git init -q . && for i in 1 2 3; do git -c user.name=t -c user.email=t@t commit -q --allow-empty -m c$i; done", repo);
const [c1, c2, c3] = sh("git log --reverse --format=%H", repo).stdout.trim().split("\n");
const stubDir = path.join(work, "stubs");
fs.mkdirSync(stubDir);
const writeExec = (dir: string, name: string, body: string) => {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};
writeExec(stubDir, "curl", 'while [ $# -gt 0 ]; do case "$1" in --output) out="$2"; shift;; *) last="$1";; esac; shift; done\necho "$last" > "$CURL_LOG"\ncp "$TARBALL" "$out"');
writeExec(stubDir, "sha256sum", 'echo "$@" > "$SHA_LOG"\nexec /usr/bin/sha256sum "$@"');
// GNU tar reads "C:/..." as a remote host on Windows; --force-local is a no-op on Linux.
writeExec(stubDir, "tar", 'exec /usr/bin/tar --force-local "$@"');
const tarSrc = path.join(work, "tarsrc");
fs.mkdirSync(tarSrc);
writeExec(tarSrc, "gitleaks", 'printf \'%s\\n\' "$@" > "$GL_ARGS"\nexit "${GL_EXIT:-0}"');
const tarball = path.join(work, "gitleaks.tar.gz");
fs.mkdirSync(path.join(repo, "scripts", "ci"), { recursive: true });
fs.copyFileSync(path.join(__dirname, "ci", "gitleaksScanRange.mjs"), path.join(repo, "scripts", "ci", "gitleaksScanRange.mjs"));
const made = sh("tar -czf ../gitleaks.tar.gz gitleaks", tarSrc);
if (made.status !== 0) throw new Error(`could not build the stub tarball: ${made.stderr}`);
const tarballSha = crypto.createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");

function runSteps(over: { sha?: string; exit?: number; scan: Record<string, string>; skipInstall?: boolean }) {
  const runner = fs.mkdtempSync(path.join(work, "runner-"));
  const log = (n: string) => fwd(path.join(runner, n));
  const env: NodeJS.ProcessEnv = {
    ...process.env, STUB_DIR: fwd(stubDir), RUNNER_TEMP: fwd(runner), TARBALL: fwd(tarball),
    CURL_LOG: log("curl.log"), SHA_LOG: log("sha.log"), GL_ARGS: log("gl.args"), GL_EXIT: String(over.exit ?? 0),
  };
  // Git Bash puts /usr/bin ahead of the inherited PATH, so the stubs are put first from inside the shell.
  const script = (s: Step, name: string) => { const p = path.join(runner, name); fs.writeFileSync(p, s.run as string); return fwd(p); };
  const bash = (file: string, e: NodeJS.ProcessEnv) => spawnSync(BASH, ["-c",
    `if command -v cygpath >/dev/null 2>&1; then d=$(cygpath -u "$STUB_DIR"); else d="$STUB_DIR"; fi; PATH="$d:$PATH"; export PATH; bash "${file}"`],
  { cwd: repo, env: e, encoding: "utf8" });
  const installEnv = { ...env, ...installStep.env, GITLEAKS_SHA256: over.sha ?? tarballSha };
  const install = over.skipInstall ? undefined : bash(script(installStep, "install.sh"), installEnv);
  const scan = bash(script(scanStep, "scan.sh"), { ...env, ...over.scan });
  const read = (n: string) => (fs.existsSync(path.join(runner, n)) ? fs.readFileSync(path.join(runner, n), "utf8") : undefined);
  return { install, scan, args: read("gl.args")?.trim().split("\n"), curl: read("curl.log")?.trim(), shaArgs: read("sha.log")?.trim(),
    extracted: fs.existsSync(path.join(runner, "gitleaks-bin", "gitleaks")) };
}

const ZERO = "0".repeat(40);
// The event payload goes through a file named by GITHUB_EVENT_PATH, exactly as on the runner (never through the environment).
let eventCounter = 0;
function ev(eventName: string, event: unknown): Record<string, string> {
  const file = path.join(work, `event-${++eventCounter}.json`);
  fs.writeFileSync(file, JSON.stringify(event));
  return { GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: fwd(file) };
}
const pr = (base: string, head: string) => ev("pull_request", { pull_request: { base: { sha: base }, head: { sha: head } } });
describe("secret-scan step scripts run under bash with a stub gitleaks", () => {
  it("bash is available (a missing bash is a failure, never a skip)", () => {
    expect(sh("echo ok", work).stdout.trim()).toBe("ok");
  });

  it("installs the pinned release URL, checking the checksum with --check --strict before extracting", () => {
    const r = runSteps({ scan: pr(c1, c3) });
    expect(r.install?.stderr).toBe("");
    expect(r.install?.status).toBe(0);
    expect(r.extracted).toBe(true);
    expect(r.curl).toBe("https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_x64.tar.gz");
    expect(r.shaArgs).toMatch(/--check/);
    expect(r.shaArgs).toMatch(/--strict/);
  });

  it("a checksum mismatch fails the install step before anything is extracted", () => {
    const r = runSteps({ sha: "0".repeat(64), scan: pr(c1, c3), skipInstall: false });
    expect(r.install?.status).not.toBe(0);
    expect(r.extracted).toBe(false);
  });

  it.each([1, 2])("a gitleaks exit of %i fails the scan step; exit 0 passes", (code) => {
    expect(runSteps({ exit: code, scan: pr(c1, c3) }).scan.status).not.toBe(0);
    expect(runSteps({ exit: 0, scan: pr(c1, c3) }).scan.status).toBe(0);
  });

  it("always passes the redacting, verbose, exit-code-2 detect arguments", () => {
    expect(runSteps({ scan: pr(c1, c3) }).args?.slice(0, 6)).toEqual(["detect", "--source", ".", "--redact", "-v", "--exit-code=2"]);
  });

  // The range logic itself is tested in scripts/ci/gitleaksScanRange.test.ts; here the step must pass exactly what the module prints.
  it("passes exactly the module's --log-opts line to gitleaks, after the fixed detect arguments", () => {
    const r = runSteps({ scan: pr(c1, c3) });
    expect(r.args).toEqual(["detect", "--source", ".", "--redact", "-v", "--exit-code=2", `--log-opts=--no-merges --first-parent ${c1}..${c3}`]);
  });

  it("a push of one commit passes the module's -1 form", () => {
    const r = runSteps({ scan: ev("push", { before: ZERO, after: c3, commits: [{ id: c3 }] }) });
    expect(r.args?.slice(6)).toEqual([`--log-opts=-1 ${c3}`]);
  });

  it("a refusal by the module fails the step and gitleaks never runs", () => {
    const r = runSteps({ scan: pr(ZERO, c3) });
    expect(r.scan.status).not.toBe(0);
    expect(r.args).toBeUndefined();
  });

  it("a skip by the module passes the step without running gitleaks", () => {
    const r = runSteps({ scan: ev("push", { before: ZERO, after: c3, commits: [] }) });
    expect(r.scan.status).toBe(0);
    expect(r.args).toBeUndefined();
  });

  it.each(["workflow_dispatch", "schedule"])("%s passes no --log-opts, so all history is scanned", (event) => {
    const r = runSteps({ scan: ev(event, {}) });
    expect(r.scan.status).toBe(0);
    expect(r.args).toEqual(["detect", "--source", ".", "--redact", "-v", "--exit-code=2"]);
  });

  it("a push of 150 commits (the Codex E2BIG case) still starts, because nothing travels through the environment", () => {
    const list = Array.from({ length: 150 }, (_v, i) => ({ id: i === 0 ? c2 : i === 149 ? c3 : i.toString(16).padStart(40, "e"), message: "x".repeat(1200) }));
    const r = runSteps({ scan: ev("push", { before: ZERO, after: c3, commits: list }) });
    expect(r.scan.status).toBe(0);
    expect(r.args?.slice(6)).toEqual([`--log-opts=--no-merges --first-parent ${c2}^..${c3}`]);
  });

  it("an added-then-removed secret: the two-commit range is passed and a finding fails the step", () => {
    const scan = ev("push", { before: ZERO, after: c3, commits: [{ id: c2 }, { id: c3 }] });
    expect(runSteps({ scan }).args?.slice(6)).toEqual([`--log-opts=--no-merges --first-parent ${c2}^..${c3}`]);
    expect(runSteps({ exit: 2, scan }).scan.status).not.toBe(0);
  });
});