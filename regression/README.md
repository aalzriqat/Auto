# Regression library (SCRUM-761 / SCRUM-760 R1-R4)

PR #710 population remediation adds twelve backend records for lost opening allocations, future openings, unsupported payable dates, later-payable offsets, shared supplier control families and the supported opening-recovery receipt control. They bind literal test titles, preserve ledger immutability, and cite the existing SCRUM-858 owner ruling. The DIRECT-sale fixtures reuse the pre-existing legacy-cash opt-out in `supplierReceivables.test.ts`; no pilot switch or opt-out census changes. Local execution does not prove current pilot availability, platform behavior or OCC.

A thirteenth record pins the Phase 1 historical-close fixture integration: the new date warning must be shown and acknowledged before close, then the original close/lock behavior remains. Both the date guard and acknowledgement requirement have killed mutation controls.

`scenarios/**/*.scenario.json` hold one record per scenario; `rulings.json` is a
public snapshot of the owner rulings they cite: comment id, digest, date only.
Never put ruling text or customer data here. Format, validators and rules live in
`scripts/regression/scenarioRecord.ts`; run `pnpm test:regression-library`.

## PR-time runner (SCRUM-761 R3)

`node scripts/regression/prRunner.mjs [--base <40-hex-commit-sha>]` runs every active backend record at its bound test and fails on any record that cannot be shown to have run and passed. An explicit base must be reachable from a local Git ref or HEAD; omitting it uses `origin/main`. It also fails when the PR touches the screen of an active browser record (`sourceGlobs`), because that replay cannot be executed there. Design, failure codes and limits: `docs/adr/2026-11-03-pr-time-scenario-runner.md`.

### Nightly and release (full tier)

`node scripts/regression/prRunner.mjs --tier full --playwright-report <json>...` requires every active record: backend records under Vitest, browser records from the Playwright JSON reports of the same run (a missing, skipped, failed or flaky execution fails; so does a candidate record). `.github/workflows/regression-library.yml` runs it nightly and on the `autoflow-release-regression-library` dispatch, on a runner-local Convex backend through the `mark`/`verify` tripwire. Cadence, what is not wired yet and why: `docs/adr/2026-11-04-library-execution-cadence.md`.

## Supplier payment amount display (SCRUM-880)

Four `supplier-payment-currency-scale-*` screen records bind the EN/AR JOD/USD
checks in `components/sourcing/SupplierPaymentDialog.money.test.tsx`. They render
the real dialog and language provider in jsdom with synthetic data, assert the
exact amount text, preserve the VAT input, and check LTR amount isolation inside
the Arabic RTL dialog. The library's `backend` level selects Vitest here; these
are screen checks, with no backend calls or browser layout certification.
`bugRef.failingFirst` identifies the commit where all four assertions failed.

The dialog renders one authoritative figure, `payable.settlementAmountMinor`;
its optional VAT field renders the supplied input string. The display uses
`lib/moneyDisplay.formatExactMinorAmount`, keeps the ISO currency suffix, and
follows the existing whole-number policy. Integer formatting preserves every
minor unit even near the safe-integer limit. Currency precision follows
[ECMA-402 Intl.NumberFormat](https://tc39.es/ecma402/#sec-currencydigits) and
[ISO 4217 List One](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml):
JOD has three minor-unit digits and USD has two. Both entries were checked on
2026-10-29. The records cite SCRUM-760's standing consistency ruling; the exact
scale and Latin-digit requirements are recorded in SCRUM-880.

The SCRUM-880 money records bind public-function tests in
`convex/sourcingPayables.test.ts`: display/posting equality, strict JOD/USD
precision refusal at purchase and settlement, writer coverage, stale
confirmation, legacy cumulative residue, and canonical new instalments.
The SCRUM-486 rows and investigation boundary are in
`docs/architecture/scrum880-supplier-payment-precision.md`. These are serial
`convex-test` checks, not platform or production certification.

## RT11-DOORS pilot containment

The `rt11-*` records cite the whole-comment digest of owner ruling
`SCRUM-760#c23862` (RT11-DOORS, 2026-10-28). Public-mutation refusal tests in
`convex/rt11DoorContainment.test.ts` use the shipped switches and compare full
contents of every application schema table plus the scheduler, including
journals, outbox, audits and command identities. Component tables are outside
that snapshot; guards precede idempotency and rate-limit component writes by
construction. The allowed controls cover pre-final reimbursement, balanced
closure, correction before payout, ordinary vehicle edits and new cost additions.
Duplicate, reorder and informational SOURCED-cost controls cover the paid-cost
boundary. UI component tests supplement these records; browser execution is a
separate certification obligation.

Historical lifecycle suites explicitly call `openRt11Doors` from
`test-utils/rt11DoorSwitches.ts`; their underlying posting/correction assertions
remain useful, but they do not certify availability during the pilot. The
RT11 backend refusal suite has no such opt-out. All evidence here is local,
serial harness/component evidence. Platform, browser and release certification
remain separate obligations under SCRUM-760/762.

## Known limits (S1)

- Prose is refused structurally (actions/observables are dotted tokens, input/value strings are short space-free tokens), but a single-word token can still be a name. A human reviews every scenario PR for public-data hygiene.
- matrixRow is required for money, permission and tenancy records but only format-checked: the SCRUM-486 matrix is not machine-readable yet, so membership cannot be joined until it is (S2/S3).
- A parameterized (test.each / describe.each) named check is refused: one record per case, or a runner census in S3.
- Skip detection is static and best-effort (indirection such as options held in a variable can beat it); the S3 runner census (named test executed and passed, not skipped or expected-fail) is the binding proof.
- An active cloud-level record is refused until a cloud runner exists (SCRUM-762); park it as a candidate.
- Free-text reasons (retiredReason/candidateReason, 300 chars) and impl.testName are only heuristically screened; reviewers check them for public-data hygiene.
- Records may not share one impl.file + testName; the title is not yet required to carry the scenario id (follow-up).
- impl.testName must equal the registered test title exactly (no substring binding).

## Record kinds

- `scenario` (default): actor + public-API steps.
- `rule` (owner ruling 2026-10-07): a pure-function money/permission rule (e.g. `saleEconomics`) described by `subject` + `inputs` instead of steps. Backend level, non-screen domain; still needs a ruling, a matrixRow and an exact `impl.testName`. Identity (de-dup) is subject + inputs + expected.
- SCRUM-595 loop-generated cases are one record per case, parked as `candidate` until the S3 runner census can bind generated titles (owner ruling 2026-10-07).


## Pilot records (S2b)

Three `rule` records bind exact titles in `convex/consignmentEconomics.test.ts` and cite SCRUM-407#c21031 (financed DIRECT sourced sale: approved-basis, not sale-price). Their `matrixRow` (`SCRUM-41-direct`) is a descriptive label of the originating bug group, not a joined SCRUM-486 row id: the matrix is not machine-readable yet. One `permission` scenario (financed finalize refused without confirm:finance_disbursement, SCRUM-407#c21031) is bound to its existing test; it claims only the refusal half because that test's accountant step is not asserted at its own step. Tenancy records stay deferred until the schema has an invariant ruling-source form.

### Known limits (S2 review)

- A `rule` record's bound test must call its `subject` and assert (static check). The expected VALUES are not compared to the test body; a record-driven runner (S3) is the binding proof.
- The ruling digest normalises whitespace only (no Unicode NFC) and the `date` is the refresh date; both are operator conventions, tracked for S3.
- The fail-closed (withhold) expectations of the pilot records come from SCRUM-41 / SCRUM-49 Lane 4; c21031 governs the approved-basis record directly.

- Ruling ids are `SCRUM-n#cN` (a comment) or `SCRUM-n#description` (the issue description). A non-owner invariant source (e.g. the tenant write guard) has no form yet; tenancy records stay deferred.
- Permission records need a located test that already asserts the refusal. Next candidate: the refusal list in convex/scrum413bDealDoors.test.ts (needs a SCRUM-413#description digest).
- SCRUM-760#c22465 holds two standing rulings (R-CONSISTENCY, R-PERMISSION; Sol 6, owner away, subject to owner override). One comment id, one digest: the digested text is the two quoted ruling sentences, each prefixed with its label (R-CONSISTENCY: / R-PERMISSION:) and joined by a newline, whitespace-normalised. A record cites the comment id and names the rule in its invariant text; there is no per-rule id form.
- SCRUM-795#c22485 (owner Q5 answer «س٥: (أ)», relayed by AF-101): the digested text is the comment's operative ruling sentence, the paragraph after `What the ruling means.`, whitespace-normalised. Six SCRUM-801 money records cite it (OTHER refused at every door during the pilot; refund still available).
- SCRUM-1142#c26963 (journal currency snapshot, a decision recorded within the owner's standing rulings on 2026-12-15): the digested text is the paragraph after `Invariant.`, whitespace-normalised. Manual-journal records about the saved, expected or locked journal currency cite it (repointed from SCRUM-1057#c26401 under SCRUM-1146 item 5); records about other journal behaviour keep SCRUM-1057#c26401.
  - Every door refuses OTHER up front, after auth and ahead of the idempotency claim, whether or not a deposit is held: `applications.finalizeDeal` and the `sales.*` doors (`create`, `completeFromQuote`, `completeDraft`) all return `DEPOSIT_OTHER_TREATMENT_DISABLED` before their first write, so a replay of a pre-switch completion that stated OTHER now refuses too. `sales.completeDraft` reaches the deposit only for a legacy quote-linked draft (SCRUM-425).
  - `refund.liabilityDebited` in the refund record is what the test proves: the refund debits the customer-deposit liability by the full deposit. The seeded deposit has no receipt journal, so a zero net balance is not claimed.

## Screen records (SCRUM-834)

SCRUM-860 adds ten separate `role-pr-*-paint` records to the anonymous PR visual runner. They paint actual mounted components and shipped EN/AR dictionaries under compiled app CSS at 375px and 1440px: refused Expenses, loading versus empty deposit queues, a configured lead source, the accountant sales list and quote choice, a lead reader's empty list without create actions, the same reader's populated detail without edit pickers, and a non-vehicle marketplace reply. Three further replays paint unresolved lead-source choices, unresolved quote statuses, and the initial HAVE_SIMILAR choice for an inventory-free responder. The NOT_AVAILABLE replay still selects that kind explicitly; it does not prove a successful HAVE_SIMILAR submission. The SDK responses are synthetic. The bridge does not reproduce the app shell, Next fonts, hydration, authentication or a real backend. The 12 states produce exactly 48 frames; the inventory rejects missing or duplicate filenames and empty or invalid PNG signatures, but does not certify pixels. The existing cockpit census keeps its own scope. These records supplement the authenticated role records below and never replace their execution.

SCRUM-860 adds four literal real-role browser replays in `playwright/tests/audit-role-access.spec.ts`: protected route mounting, the lead screen/create dialog, approval queue visibility, and the sales quote picker. They cite the existing SCRUM-760 R-PERMISSION ruling and run for every attested role without role skips. `AUDITED_ROLE` means the actual backend-attested role for that job; expectations use its unchanged permission set. These tests belong to the exact-role preview runner on main's scheduled/manual audit, before its final tenant-isolation mutation; the PR visual runner does not execute them. The ordinary authenticated browser config excludes this role-fixture file because it does not provision that role fixture; the anonymous paint file runs in its own visual project. The pilot evidence package now requires the native Playwright report from the same invocation to show all four cases passed; missing, skipped or duplicate case evidence refuses completeness even when all route screenshots exist. Existing matrix cells still cover EN/AR and phone/desktop; these records do not claim that the new full matrix has executed. The component controls remain the lower-level failing-first replays; browser collection alone is not runtime certification.

Seven `screen` / `browser` records bind exact titles in `playwright/tests/deal-cost-reconcile-route.spec.ts`: an unchecked finance-company fee reconciled from its Handover costs row in EN and AR at 1280px and 390px (four records), a disputed appraisal fee corrected then removed (AR, 390px), and the bound execution fee reconciled from its own section (EN 1280px, AR 390px). They are interactive replays in a signed-in session against the real backend; the deal is built through the screens (and, for the execution-fee case, its lender is configured in Settings), but the cost setup runs through public commands, not screens: the cost line is recorded with `recordDealFee` (no screen creates these fee types), the appraisal case also reconciles an anchor line and records a second fee that way, and the execution-fee case binds its line with `bindExecutionFeeLine`. Only the action under test is clicked.

- They cite SCRUM-760#c22465 for R-CONSISTENCY, the nearest standing ruling ("the same business measure must agree across screens"): the closing checklist and the costs panel must agree on what is unchecked and offer the action that clears it. The rule that every readiness blocker has a visible action is stated in SCRUM-834 (finding, not an owner ruling) and SCRUM-417; there is no snapshot entry for it, so no record cites it.
- The generic-row records do not prove the execution-fee path: the default finance company has a zero fee, so that section is not drawn for it. The execution-fee records run on a second deal created against a lender configured with a fee (`EXECUTION_FEE_COMPANY` in `playwright/fixtures/financedDeal.ts`).
- Not in the browser: the permission negatives (both E2E seats hold both permissions, so no seat is refused; the SALES-without-confirm gating is in `HandoverCostRowRoutes.test.tsx` and `HandoverExecutionFeeReconcile.test.tsx`) and the foreign-currency negative (the public command cannot create such a line; component and `financeDealCosts.test.ts` levels).
- A record is bound by title and by static checks only. Whether the replay passes is decided by running it; this change did not run it.

Two permission records bind the literal configuration-choice read-budget tests and their SCRUM-486 matrix rows. They retain the final active row at 8,192 configured rows and refuse an 8,193rd row; inactive rows count. They do not certify platform capacity or measured I/O.

The lead-detail reader adds a backend authority record and `role-pr-lead-reader-detail-paint`. The paint inventory now comprises 12 states and exactly 48 EN/AR phone/desktop frames; it does not certify backend identity or live routing.

## Local record execution advisory (SCRUM-761 S3)

This entry requires Node 22.18.0 or later with native `import.meta.main` support; the pinned CI runtime is 22.21.1. Unsupported runtimes refuse instead of silently succeeding. Each declared option accepts one occurrence and one string value; repeated options refuse instead of choosing the first or last value. Supplied revision options must be nonblank full commit SHAs. Invalid CLI arguments exit nonzero without publishing a receipt because their output destination has not been validated.

The existing source directory and output parent are resolved physically before execution or publication. An external directory link pointing into source refuses; an output link to an external directory remains supported. The selected test file is passed to Vitest as an absolute positional path, so a literal filename beginning with `--` stays a test filter. These checks do not sandbox the caller-selected repository or protect against concurrent hostile directory replacement.

`node scripts/regression/runLocalExecution.mjs --scenario opening-all-families-public-rehearsal` resolves the existing record and actually runs its named top-level backend test with one Vitest worker, no watch, retry or file parallelism. This first supported opening path is a local `convex-test` harness observation. It neither certifies the rest of the library nor represents authenticated browser, platform, OCC or production evidence. The command runs on the checkout it is launched from: the host's working directory selects the source root, and an optional `--root <path>` only confirms that same directory (a different path refuses with `ROOT_CONTEXT_MISMATCH`). There is no output option: the receipt is always `result.json`, created exclusively inside a fresh evidence directory outside the source checkout, and the printed JSON reports its location. The default evidence directory is created fresh (owner-only) in the system temp directory after that location is checked to be outside the checkout; the receipt file is created exclusively (`wx`) and its handle is held for the whole run, so the final write goes through that descriptor and replacing the directory or a parent link while the child runs cannot redirect it; a pre-existing `result.json` refuses. The native report does not travel through any file: the Vitest reporter writes it to an extra pipe (fd 3) that only the Vitest main process holds, and nothing the child leaves on disk is read. Forked test workers do not inherit that pipe. A Vitest config executes in the main process and could write that pipe, so Vitest never runs from the working tree: the host exports the observed HEAD commit into a fresh directory outside the checkout and runs there. The blobs are written straight from the object database (`--no-replace-objects`, here and in the reporter's base-record reads) and each is re-hashed by Git itself (`git hash-object --no-filters`, never Node's SHA-1), so no smudge filter, attributes file, hook, replace ref or working-tree state can change the bytes; ignored, assume-unchanged, skip-worktree or hidden-untracked files cannot take part, and a tracked `node_modules`, a path that could leave or alias the export, or a symlink refuses. The bytes are the commit's own, with three stated differences: the executable bit is not restored, a Git LFS file stays its pointer text, and a submodule is an empty directory. The reporter and the Vitest main process are not read from the harness working tree either: its `scripts/`, `package.json` and `tsconfig*.json` are exported from the harness checkout's own HEAD the same way into a second directory, so an edit hidden with assume-unchanged or skip-worktree, an untracked or ignored shadow file, or any line-ending change in that working tree never takes part. The two files the CLI process itself runs from (`scripts/regression/runLocalExecution.mjs` and `scripts/trustedGit.mjs`) are loaded before any export exists, so they are compared with the harness HEAD's own bytes and a difference refuses with `HARNESS_NOT_COMMITTED` (verdict `UNAVAILABLE`, no test run). The only tolerated difference is an exact whole-file LF-to-CRLF conversion of a committed file that has no CR, which is what `core.autocrlf=true` produces; `\r\r\n`, mixed endings and any other byte are refused. The receipt records `harness: { head, closureMatchesHead }`. Stated limit: this is best-effort detection, not protection. An entry file that was itself tampered with can skip its own check, and an invoker who needs more must start the CLI from a trusted copy. The harness checkout must be a repository top level whose HEAD contains the reporter, else `HARNESS_UNVERIFIED`. Scope decision: Vitest reads no `.npmrc`, pnpm workspace file or lockfile when it runs, so those are install-time inputs and are not exported; `node_modules` of both checkouts is a trusted environment reached through links. Both directories are removed afterwards, the links first; if a link cannot be detached (the detach reports failure), everything else is still removed and the run fails with `EXPORT_CLEANUP_INCOMPLETE`; if a detach or removal throws, entries may remain, and the run fails with `EXPORT_CLEANUP_INCOMPLETE` too. Both hold on success and on every throw path. The receipt records `execution.from: "HEAD_EXPORT"`. Visible uncommitted edits still refuse with `SOURCE_NOT_COMMITTED`, so a verdict about HEAD is never read as one about an edited tree. The exported tree must have at most one config file (matched case-insensitively) and it must be a regular file, else `TRUSTED_CONFIG_REQUIRED`; a change to the exported files during the run is `SOURCE_CHANGED_DURING_EXECUTION`. Installed dependencies in `node_modules` are part of the trusted environment. `GIT_*`, `NODE_OPTIONS`, `NODE_PATH`, `VITE*`, `VITEST*`, `npm_config_*` and `PNPM_*` environment variables are not passed to Git or Vitest, and the fork pool is pinned on the command line. Stated limit: the committed config, the selected test and everything they import are the code under test and run with the invoker's privileges, so committed code can still forge a report; the receipt is local advisory evidence only, never a trusted attestation. A trusted embedding caller may pass an explicit `{ root, evidenceDirectory }` context to `main`; arguments never choose it. An optional `--base <full-commit-sha>` supplies the immutable base library for existing transition validation; default is the observed local HEAD. `--expect-head <full-sha>` checks a requested label against the locally observed Git HEAD, without making that observation trusted.

The native Vitest 4.1.9 Reporter reuses `loadLibrary`, `validateLibrary` and `validateTransitions`, and retains the selected record's fingerprint/status and any retirement reason. Only the two fields actually consumed by transition validation are projected from immutable base records; its runtime policy is unchanged. Native events supply the actual test ID, module/name/full name, literal project name (the unnamed default is empty), outcome, expected-failure option and retry/repeat/flaky diagnostics. Exactly one ordinary passing execution is required; zero, duplicate, skipped, unfinished, failed, expected-failure-as-pass, retries, incomplete reporting, unhandled errors and nonzero child exit refuse. Native IDs depend on project, module URL and test order; they are not a universal scenario ID. Built-in JSON status alone does not carry the expected-failure/identity evidence needed for this join.

The parent observes all Git-listed nonignored source files before and after execution and refuses changed source or unsupported source symlinks. HEAD/tree/digest/dirty state are **unattested local observations**; candidate code, environment variables, record actor labels and this output cannot manufacture trusted GitHub producer authority. In particular, no role is inferred from record steps or test metadata. FAIL and UNAVAILABLE exit nonzero locally. No workflow, required check, pin, registry or production switch is changed; these receipts are not a new release gate. CI artifact/run/controller binding and any required-check promotion remain separately scoped work.

`localExecution.test.ts` uses isolated temporary repositories and real child Vitest invocations to exercise runtime skip, dynamic expected failure, zero-case success, duplicate projects, changed source, missing binding, ruling drift, active demotion, retirement without reason and a mismatched requested HEAD. Runtime-indirect skip/fails fixtures deliberately exercise the definition validator's documented static-analysis limit; no validator is disabled. Fixture-only seed commits create real base objects, never commits on the application branch. The real opening record must also run separately against the final source; toy fixture results are not opening acceptance. See [Vitest reporters](https://vitest.dev/guide/advanced/reporters.html), with exact compatibility checked against the installed package rather than assuming newer documentation APIs.

## Phone capture boundary (SCRUM-760)

Four phone-audit screen records bind the delayed-dismissal, persistent-drawer, absent-drawer and accessibility-hidden obstruction controls in `playwright/tests/audit-navigation-dismissal.spec.ts`. They run in both the role audit and the credential-free PR visual gate, without auth dependencies or recordings; those projects have zero retries. The default Playwright configuration also collects the navigation and capture diagnostic specs in Trusted Main E2E. That configuration allows one retry under CI, so a passing trusted-main result alone does not establish a first-attempt pass. This collection description is not runtime evidence. The helper counts dialog DOM nodes including hidden nodes; an accessible-role count alone can reach zero while a visible dialog still obstructs the page. This measures dialog removal, not arbitrary backdrops or complete screenshot correctness. Actual phone capture inspection remains required.

Their `SCRUM-760#description` digest now covers the entire approved October 25 Markdown description returned by Atlassian Rovo, including the published backlog reconciliation and web-only pilot clarification, whitespace-normalized by `digestRulingText`; comments and paraphrases are excluded. The snapshot and all four references were refreshed together on 2026-10-25 to digest `786d64fe9796257a35704c5dbe0ae31f8b802f238e6906c2fee2a65b348f6f69`. The phone-browser screen oracles and their fingerprints remain unchanged; mobile-app exclusion does not exclude phone-sized web capture. Original causal evidence removes only the observed-removal assertion; the added DOM self-attack leaves a visible dialog with aria-hidden=true and reproduces a false pass before includeHidden. It is not a claim that aria-hidden caused the original production-like obstruction, nor that an older commit executed tests that did not yet exist.

## Supplier accumulation and trade-in precision (SCRUM-880 round 5)

Three records bind the cumulative lost-fils refusal and both public trade-in
completion doors. The supplier check asserts unchanged state on refusal and
literal total cash credits after a corrected final payment. Trade-in checks
assert unchanged state, field-specific EN/AR errors and matching vehicle cost,
inventory debit and receivable credit. Each door has its own literal test title
for executable-library binding. Trade-in tests retain the existing legacy cash
fixture containment opt-out; no pilot reachability or runtime certification is
claimed. Matrix rows are in the SCRUM-880 architecture note.

## Supplier concession records (SCRUM-766 PR-C)

Sixteen backend records bind exact titles in `convex/supplierConcession.scrum766c.test.ts` (twelve money, four permission). Two of them (`supplier-concession-refused-on-a-deal-not-on-the-current-plan`, `supplier-concession-stored-without-a-current-plan-refuses-finalize`) record the plan rule: a concession is refused with the coded error `SUPPLIER_CONCESSION_PLAN_REFUSED` on a deal that does not close on the current (v3) sale plan with a finance company, at the resolve door and at completion. They cite SCRUM-407#c21031 (consigned financed economics), SCRUM-760#description (pilot scope) and, for the permission records, SCRUM-760#c22465 (R-PERMISSION). The rulings that govern them are SCRUM-760 c23812 (ruling 3: the concession is in the pilot, for SOURCED vehicles only, split against the server-computed total net shortfall) and SCRUM-766 c23841 (the owner approved the commission basis M = K - E_eff - contra, 77.5 in the worked example, and accepted Q2-Q8 as implemented). All fourteen records cite c23812, and the commission record also cites c23841; both are in `rulings.json` with a whole-comment digest (the convention above), refreshed 2026-10-28 with `refreshRulings.mjs`. The digest covers all eleven rulings in c23812, so a change to any of them changes it.  A ruling change updates these records in the same change.  Harness evidence only.

## Opening closure records (SCRUM-858)

Fifteen backend money records (`opening-recon-*`, `opening-journal-*`, `opening-prepaid-*-remainder-in-final-month`) bind literal titles in `convex/openingClosureReaders.scrum858.test.ts`, `convex/openingReversalDoors.scrum858.test.ts` and `convex/openingPrepaidRounding.scrum858.test.ts`. They record that an opening-balance reconciliation difference is reported under the fixed EN/AR label and never posted, that no door reverses the opening journal, and that opening prepaid rounding puts the remainder in the final month. They cite SCRUM-858#c23884 (owner ruling 2026-10-29: no invented balancing entry, a reported difference stays unresolved until supported). The untampered-reconciliation record also cites SCRUM-760#c22465 (R-CONSISTENCY) because it checks that the four readers agree with the ledger. Steps named `harness.*` stand for direct test seeding, not a public API. The 14-case tamper table and the PENDING/FAILED and close-checklist cases run in the same files but are parameterized, so they are not bound; four named rows (one per family) are. Local serial `convex-test` evidence only.

## Suppliers management screen (SCRUM-887)

Five records cite the SCRUM-760 pilot-scope description digest. Three were added with the slice A authority checks: the finance-viewer read-and-refuse permission record, the vehicle-only-role refusal that keeps the picker narrow, and the tenancy record. Two cover the round 6 behaviours and bind exact titles:

- `supplier-management-list-read-range-is-bounded-and-split-never-oversized` (permission, backend) binds the distant-`endCursor` test in `convex/suppliers.management.scrum887.test.ts`. `listForManagement` passes `maximumRowsRead` (the smaller of the caller's value and 100) to `paginate`, so a range wider than the bound comes back `SplitRequired` with a `splitCursor`, and the halves together cover all 120 seeded rows. This is the unrestricted-resource-consumption control ([OWASP API4:2023](https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/)); Convex documents that an `endCursor` defines the range independently of `numItems` ([PaginationOptions](https://docs.convex.dev/api/interfaces/server.PaginationOptions)). The record claims only what that test asserts. The separate NaN `numItems` test is not bound, and no test exercises Infinity, zero or negative counts through `boundedCount`.
- `supplier-search-empty-result-at-the-cap-says-the-search-did-not-finish` (screen, `backend` level so Vitest runs it in jsdom) binds the EN and AR empty-and-truncated test in `components/suppliers/management/SupplierManagement.test.tsx`: the `role="status"` message `SuppliersSearchTruncatedNoMatch` replaces "No match". The companion test that an empty, non-truncated search still says "No match" is not bound by a record. No browser layout or rendered-frame certification is claimed.

The read-bound record's matrix row (`SCRUM887-suppliers-management-read-bound`) is in `docs/architecture/scrum486-certification-oracle.md`. Serial `convex-test` and jsdom evidence only.

## Bombadil signed-out explorer (SCRUM-1005)

An advisory second unscripted explorer for the signed-out pages; see `bombadil/README.md` for how a violation becomes a record here.
