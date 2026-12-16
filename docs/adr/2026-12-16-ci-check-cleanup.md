# CI check cleanup: slow report-only scanners leave the pull request path

Status: accepted (owner request 2026-12-16, first of a series on faster, more meaningful PR checks). No required check is removed or renamed.

## Evidence (PR 1014, head 1ecc65512, check-runs API and workflow files)

Same run seen twice, not duplicate work. A SARIF upload (`github/codeql-action/upload-sarif`) makes GitHub Advanced Security publish a separate result check named after the tool. These are one scan each:

| Visible entries | Producer | Verdict |
| --- | --- | --- |
| `semgrep` (Security) + `Semgrep OSS` | github-actions job + github-advanced-security result | one run |
| `osv-scanner` x2 | job + SARIF result (already documented in `.github/release-waivers.json`) | one run |
| `checkov` + `Checkov` | job + SARIF result | one run |
| `Analyze (...)` + `CodeQL` | CodeQL default setup job + SARIF result | one run |

Real overlap: the `semgrep` job (CE rulesets) and `semgrep-cloud-platform/scan` (Semgrep app, producer `semgrep-code-aalzriqat`) are two Semgrep scans of every PR. The app is configured in a third-party dashboard and is left alone.

## Decision

1. `nuclei` and `zap-baseline` no longer run on pull requests. They scan `http://localhost:3000`, a production build started on the runner with placeholder Clerk and Convex values, so they see only the public shell and the HTTP headers of the Next server. That does not depend on a PR's diff. Each costs a full install and `pnpm build` (nuclei 6.3 min, zap 3.6 min on PR 1014). Both are `continue-on-error`, `fail_action: false`, and listed as report-only in `release-waivers.json`. They now run on push to main, nightly (`schedule`, 02:23 UTC) and `workflow_dispatch`.
2. `semgrep` (CE job, 4.1 min on PR 1014) no longer runs on pull requests, because the Semgrep app already scans every PR. It still runs on push to main, nightly and on demand, and still uploads SARIF, so Code Scanning keeps its alerts. Report-only, not required, not in the release guard's required list. Owner may reverse this by deleting the one `if:` line if the Semgrep app is later dropped.
3. Kept on PRs: `osv-scanner` (0.5 min; OSV database differs from `pnpm audit`) and `checkov` (0.5 min; cheap). Checkov's `github_actions` framework overlaps with CodeQL `Analyze (actions)`; it is too cheap to be worth a change.

Jobs are skipped with a job-level `if`, not deleted, so job names and the two health-check curls pinned by `prWorkflowSecretBoundary.test.ts` are unchanged.

## Red on every PR, deliberately not changed

- `authenticated-pr-e2e-admission` and `authenticated-pr-e2e` (published by the `Trusted Browser Attack Swarm` workflow_run, shown under the CodeQL group only because API-created check-runs attach to an app suite): the admission job writes a red record that only the swarm's finish step can turn green (SCRUM-757 design, an intentional signal). Every PR since 2026-12-16 06:39 has stayed red because the swarm job `exact-candidate-build` fails in `scripts/intelligence/clerkPublicJwtKey.mjs` with "Clerk Backend API session token creation failed with HTTP 415" (`POST /sessions/{id}/tokens` is sent with no body and no content-type, `request()` adds `content-type` only when a body exists). This is a fixable bug in a trusted authenticated path (category b), not a removal. Follow-up: SCRUM-1131 area, needs a Clerk-secret run to prove the fix.
- `trusted-review-evidence`: report-only pointer written from main by `trusted-review-evidence.yml`; `INVALID` while a PR lacks seat evidence. Intentional signal, kept.
- Vercel preview ("Vercel – auto", "Account is blocked"): handled by the last section of this ADR (previews off).

## Owner dashboard items (not changed here)

Semgrep app (`semgrep-cloud-platform/scan`) policy, GitGuardian, CodeQL default-setup language list (`Analyze (actions)` is in the release-required list, keep).

## Expected effect

Three jobs fewer per PR, about 14 runner-minutes (nuclei 6.3 + zap 3.6 + semgrep 4.1), run in parallel with the required checks, so wall-clock gain is small and runner capacity gain is real. The five required PR checks of the pilot gate are unchanged.

## Vercel previews off (owner ruling 2026-12-16: previews use up the deployment quota)

This replaces the earlier "ignored by owner ruling" line above. Root `vercel.json` did not exist (no other `vercel.json` in the repo, none pinned by any test or script), so it is created with only the `git` key; no build, route or env setting is touched.

```json
{ "git": { "deploymentEnabled": { "*": false, "**": false, "main": true } } }
```

Source: Vercel, "Git Configuration", `git.deploymentEnabled` (https://vercel.com/docs/project-configuration/git-configuration, last updated 2026-08-25): an object of branch pattern to boolean, default `true` for unspecified branches; patterns use minimatch syntax; "If a branch matches multiple rules and at least one rule is `true`, a deployment will occur." So `main` (matches `**` false and `main` true) still deploys, and every other branch is off.

Glob caveat: in minimatch `*` does not cross `/`, `**` does. Vercel's page does not say this for branch names, so both `*` (single-segment names such as `fix-x`) and `**` (names with slashes such as `claude/x`) are listed. Not provable offline: confirm on the first PR after merge that no new Vercel deployment is created for a `claude/...` branch. Production deploys from `main` are unchanged, and the manual-promote notes are untouched.

Effect on the "Vercel – auto" status: Vercel does not create the deployment, so no commit status is posted for those branches. The expected result is that the status is absent, not skipped and not red. It is not a required check (`release-waivers.json`, `noProducerIdentity`). Vercel's page does not state this explicitly; verify on the first PR.
