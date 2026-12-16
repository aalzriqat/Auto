/**
 * SCRUM-753: secret-scan runs the open-source gitleaks CLI (MIT), which needs no license key, instead of
 * gitleaks/gitleaks-action (license required for organization-owned repositories). The release is pinned by version and
 * by the sha256 of its tarball (from the release's published gitleaks_8.24.3_checksums.txt).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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

  it("scans the same ranges as the action: PR commits, pushed commits, merge group, everything otherwise", () => {
    expect(job).toContain("--no-merges --first-parent");
    expect(job).toContain("github.event.pull_request.base.sha");
    expect(job).toContain("github.event.pull_request.head.sha");
    expect(job).toContain("github.event.before");
    expect(job).toContain("github.sha");
    expect(job).toContain("github.event.merge_group.base_sha");
    expect(job).toContain("github.event.merge_group.head_sha");
    // Fail closed: an unusable range never silently scans nothing.
    expect(job).toMatch(/pull_request\|merge_group\)[\s\S]*exit 1/);
  });
});
