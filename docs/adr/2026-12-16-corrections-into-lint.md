# Agent corrections become lint rules (SCRUM-1151)

Status: accepted, 2026-12-16. Epic SCRUM-1151 (80 merged PRs a day, following Lauren Tan's pstack method).

## Decision

Every correction the owner repeats to an agent is fixed at the highest level that works, in this order: architecture, types, a lint rule whose message names the fix, a test, and prose last. When a mistake repeats, the lint rule comes first so that no new instance can land. `.claude/skills/correct/SKILL.md` already states this order; this ADR is the first pass of it over the recorded corrections.

Sources read: the `autoflow-*` and `implementer-*` entries of the owner's agent memory, `AGENTS.md`, `.claude/skills/README.md`, `docs/agents/`, `docs/testing/`.

Method precedent (the existing guardrail pattern, so no new framework): `eslint.config.mjs` already carries one correction as a rule with a fix-naming message (`no-restricted-imports` on the raw Convex mutation builder), and `quality/guardrails/` ratchets what cannot be zero. New rules follow ESLint's custom-rule contract (https://eslint.org/docs/latest/extend/custom-rules): `meta.messages`, `context.report({ messageId })`, a schema, and tests that run the real config.

## Inventory

"Late" means a required check catches it, but only in a unit slice or CI step that starts after about 35 minutes in the queue; a lint rule catches it at edit time and in the fast `lint` job.

| # | Correction | Enforced today? | Deterministic? | Proposed rule |
|---|---|---|---|---|
| 1 | New test files use literal `vi.spyOn` method names and `vi.mock` specifiers (PR 920) | Late: `test-utils/pilotConfigParity.test.ts` | Yes | ADDED `autoflow/literal-mock-targets` |
| 2 | No spread inside `ORGANIZATION_DELETION_STEPS` (PR 924) | Late: `scripts/receiptAuthorityStructuralRatchet.test.ts` | Yes | ADDED `no-restricted-syntax` selector on `convex/adminOrgs.ts` |
| 3 | No NOSONAR, coverage-ignore pragma or `@ts-nocheck` (owner rule) | No. `quality/guardrails/ratchets.mjs` counts only `any`, `as unknown as`, `@ts-ignore`, `@ts-expect-error` | Yes | ADDED `autoflow/no-suppression-comments` |
| 4 | A scenario that cannot run is a failure, never a skip; no `.only` (SCRUM-760) | Partly: `scripts/regression/scenarioRecord.test.ts` for scenario-bound files only | Yes | ADDED `autoflow/no-skipped-or-focused-tests` |
| 5 | No fixed sleeps in Playwright; wait on the condition (flaky `playwright`/`local-scenarios` reds, ruling 2026-10-28) | No | Yes | ADDED `autoflow/no-fixed-sleep` |
| 6 | Touching a client file with a baselined contract-skew call needs evidence renewal (PR 919, 902) | Late: `type-check` job step "Contract-skew renewal evidence coverage" | Yes (blob compare) | Follow-up: fast pre-push script in the `lint` job |
| 7 | `package.json` / lockfile / workspace change needs the three pins in `test-utils/supplierNavigationAudit` renewed (PR 916, 880) | Late: `scripts/intelligence/supplierNavigationDoors.test.ts` | Yes (hash compare) | Follow-up: same fast script, message names `EXECUTION_INPUTS` and `closurePins.ts` |
| 8 | `errors.ts` / `convexTest.ts` change needs `scripts/intelligence` pin renewal (PR 931, SCRUM-997) | Late: closure pin tests | Yes (hash compare) | Follow-up: same fast script |
| 9 | New public money command or table needs `economicCommandClassification` and `orgResetReferences` pins (SCRUM-1054) | Late: `scripts/economicCommandCensus.test.ts`, `orgFinancialResetReferenceCoverage.test.ts` | Yes | Follow-up: guardrail kind that names the missing registry |
| 10 | Edits to `convex/domains/deal/*` need `protectedSourcePins` post-images (PR 962) | Late: `scripts/protectedSourcePins.test.ts` | Yes | Follow-up: fast script |
| 11 | Test helper named `use*` called at module top level (PR 940) | Yes: `react-hooks/rules-of-hooks` in `pnpm lint` | Yes | None |
| 12 | `@ts-expect-error` over an `.mjs` import is "unused" (PR 932) | Yes: root `tsc` | Yes | None |
| 13 | Mutations built only from `convex/functions.ts` | Yes: `eslint.config.mjs` `no-restricted-imports` | Yes | None |
| 14 | Source files at most 600 lines | Yes: `quality/guardrails/sourceLines.mjs` | Yes | None |
| 15 | Count-pin assertions in tests | Yes: `quality/guardrails/countPins.mjs` | Yes | None |
| 16 | Never `git stash`, `git add -A`; kill only processes whose command line holds the worktree path | No (brief text only) | Yes, in a `.claude/settings.json` PreToolUse hook | Follow-up: hook, outside lint |
| 17 | Retiring a scenario needs its ruling on main first (PR 940) | Late and not required: `local-scenarios` `SCENARIO_RETIREMENT_UNPROVEN` | Yes | Follow-up: make the check required, not a lint rule |
| 18 | ADR in the branch before a money or permission PR (PR 931) | Partly: `skill-evidence` checks the PR body | Yes (path rule: money paths changed implies a new `docs/adr/*`) | Follow-up: guardrail |
| 19 | A screen calling a new Convex function ships after the backend deploy (2026-11-29 outage) | Weak: contract-skew reads the paused cloud (SCRUM-1027) | Not in lint | Release order, judgment |
| 20 | Never dispatch `playwright.yml` or `accounting-rehearsal.yml` by hand | At release only: the deploy guard refuses duplicates | Partly | Keep |
| 21 | RTL: logical Tailwind classes (`ms-`, `pe-`, `text-start`) instead of `ml-`, `pr-`, `text-left` | No | Mostly; about 140 hits in 37 `components/` files, and centring uses such as `left-1/2` are legitimate | Needs a design decision on precision before a rule |
| 22 | UI strings through the i18n dictionaries, EN and AR | No | Heuristic only | Ratchet candidate, not a rule |
| 23 | Backend functions: try/catch, `console.error`, generic client message (global rule 2) | No | Not reliably | Judgment |
| 24 | No `.map()` on a possibly undefined value (global rule 3) | Partly: `strict` null checks in `tsc` | Yes via type-aware lint | Candidate: `@typescript-eslint/no-unnecessary-condition`, cost of type-aware lint unmeasured |
| 25 | Money in minor units through `convex/utils/money.ts`, not `toFixed` / `parseFloat` | No | Yes, but only 4 production hits and recurrence is not recorded | Wait for a second occurrence |
| 26 | Seats never run `pilotConfigParity` concurrently; per-seat export directories | No | No | Process; mitigated by #1 |
| 27 | Never merge while a release is in flight | Deploy guard refuses a moved tip | n/a | Keep |
| 28 | Read pinned production facts before design; decide within rulings; low findings become tickets | No | No | Judgment, stays prose |

## Rules added

All four custom rules live in the `autoflow` plugin (`quality/eslint/autoflowRules.mjs`), are switched on in `quality/eslint/correctionConfig.mjs`, which `eslint.config.mjs` spreads last, and run in the existing required `lint` job through `pnpm lint`. No new check was added.

| Rule | Scope | Message names the fix |
|---|---|---|
| `autoflow/literal-mock-targets` | `**/*.test.{ts,tsx}`; suites labelled `NON-PILOT-CERTIFYING` or listed in `test-utils/nonPilotCertifyingBaseline.json` are left to the census, exactly as the census treats them | "Write the path as a plain string ... one `vi.spyOn(target, "log")` per method" |
| `autoflow/no-suppression-comments` | every source file | "fix the finding Sonar reported", "cover the branch with a test", "type the file" |
| `autoflow/no-skipped-or-focused-tests` | `*.test.*`, `*.spec.*`, `playwright/**` | "Fix the test so it runs, or delete it and record the reason"; `.only` "disables every other test in the file". `skipIf` is a platform gate and is allowed |
| `autoflow/no-fixed-sleep` | every source file | "`await expect(locator).toBeVisible()`, `page.waitForResponse(...)` or `expect.poll(...)`" |
| `no-restricted-syntax` (built in) | `convex/adminOrgs.ts` | "Write each `ORGANIZATION_DELETION_STEPS` entry as a literal object" |

## Grandfathered files

`quality/eslint/grandfathered.json` lists the files that already broke a rule when it landed, so no existing code is flagged. It may only shrink: `quality/eslint/autoflowRules.test.ts` re-enables each rule on its listed files and fails when a file no longer breaks it. Adding an entry to get a change through is not allowed; fix the code the message names.

- `no-suppression-comments`: `convex/orgCustomFields.ts`, `convex/orgPipelineStages.ts` (`v8 ignore else`), `scripts/accountingPreviewRehearsal.mjs` (`c8 ignore start`/`stop`), and the fixture `scripts/contractSkew/__fixtures__/skipGateAlias.tsx`, whose `NOSONAR` comments are the input the contract-skew census must read. `apps/**` is outside the root lint and keeps its `istanbul ignore` pragmas.
- `no-skipped-or-focused-tests`: four Playwright specs with opt-in environment guards (`cross-screen-oracle`, `deal-scenarios`, `jev-form-explorer`, `deal-cockpit-measure`).
- `no-fixed-sleep`: seven Playwright files and `scripts/intelligence/browserAttackSwarmHandlers.ts`.
- `literal-mock-targets` and the deletion-manifest rule: no existing violations.

## Residual gaps

- A pull request can edit `grandfathered.json` or the rule configuration. This is the same residual risk `quality/guardrails/check.mjs` documents for itself; the edit is visible in review, and the shrink-only test fails when a listed file stops breaking its rule.
- Rows 6 to 10 are late checks that a fast script could move into the `lint` job. They need pin-renewal knowledge and are left as follow-up tickets rather than widened into this change.
- Row 16 is the most frequent correction in agent briefs and needs a hook, not lint.
