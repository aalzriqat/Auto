# Protected source pin renewal history

The notes below were moved from the original pin table. They record historical source changes and review obligations at the revisions they name. The current byte counts and digests are in [the reviewed manifest](../../scripts/protectedSourcePinManifest.ts).

## SCRUM-968 PR 2 receipt doors and terms lock (all dark)

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-968 (cash deals must work with no blockers, 2026-12-02; owner self-approval on cash deals, comment 26609), and the coordinator recorded the renewal in comment 26636. Independent certification is required on the exact renewed revision. Three protected files change and every change is dark in production today. `handover.ts` and `expectedPayment.ts` (`correctExpectedPayment`) refuse a change to the deal terms after handover only while the application holds a live, unconsumed APPROVED cash balance approval; no such row can be created while `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` is on, so no existing deal meets the condition and finalize stays reachable. `cancellation.ts` calls `retainCashApplicationReceiptCredit` immediately before the closed-application teardown; it acts only when an active sale-invoice receipt exists, and such receipts exist only after `SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED` is lifted, so for every existing deal it reads the sale, finds a zero receipt total and returns. Previous postimages: cancellation.ts 13265 bytes, sha256 d433b9d1ffd72a0b7c41a0aefb0dc72b3bf7b4b5e8d7a4a0bb2e50ecb3052ff8; expectedPayment.ts 14243 bytes, sha256 2ee4f53fc0239689f58f1e903160990fffc1753681e337482998e3cedbb6a96e; handover.ts 13997 bytes, sha256 e8d0287f01d855ca12de2853ed9c504c4494d61edc2abf47aaa8f6898bc416cd. The three pins were recomputed from the LF-normalized source.

## SCRUM-968 PR 2 fix round 1: cancel ends the cash-balance approval

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-968 (cash deals must work with no blockers, 2026-12-02), and the coordinator recorded the review finding behind it in comment 26637. `cancellationTeardown.ts` changes in one place: `closeOutCancelledApplication`, which the closed cancel, the non-closed cancel and `finishDealUnwind` all call, now marks the application's PENDING and APPROVED cash-balance approvals CANCELLED in the same transaction, with a reason beginning "The application was cancelled:" and a `CANCEL_CASH_SALE_BALANCE` audit row. A CONSUMED approval is not touched. It is live on deploy but acts on nothing: such approvals can be created only once `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` is lifted, and production held no `cashSaleBalanceApprovals` row on 2026-12-02 (read-only check). Previous postimage: cancellationTeardown.ts 16120 bytes, sha256 b2b04b27e1d76132935555ca0c52b6d3677e2826790f8d04ee137716f4520cb2. Renewed: 17860 bytes, sha256 3779332c01009835358e780074adcd3318a63d841417679d4929b453bf150639. Independent certification is required on the exact renewed revision.
## SCRUM-968 PR 2 fix round 2: the cancel ends every cash-balance approval

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-968 (cash deals must work with no blockers, 2026-12-02), and the coordinator recorded the review findings behind it in comment 26653. `cancellationTeardown.ts` changes in one place: `endLiveCashBalanceApprovals` read at most 10 PENDING and 10 APPROVED approvals of the application, so an eleventh could stay live after the cancel. It now drains each status in batches of 10 until a batch returns fewer than 10; each row is still marked CANCELLED with the same reason and `CANCEL_CASH_SALE_BALANCE` audit row, and a CONSUMED approval is still not touched. It is live on deploy but acts on nothing: such approvals can be created only once `CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` is lifted, and production held no `cashSaleBalanceApprovals` row on 2026-12-03 (read-only check). Previous postimage: cancellationTeardown.ts 17860 bytes, sha256 3779332c01009835358e780074adcd3318a63d841417679d4929b453bf150639. Renewed: 18121 bytes, sha256 fbdb32492ef9cce41974f2a0af68d7db0880a9d0f80246bb047fcdeaed53007f. Independent certification is required on the exact renewed revision.

## SCRUM-613 approved financing amount

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-613 (comments 25960 and 25987). The finalize door refuses with the coded excess refusal when the approved financing amount leaves an excess that the posting plans cannot book; the check is now the shared `assertApprovalExcessPostable`, which `closingReadinessInputsOrRefusal` (the seam shared by finalize, the readiness screen and the payment to the finance company) also calls first, so every door refuses the same way before anything is written. The settlement-figures file passes the stored approval excess into the cockpit management profit. Previous postimages: finalizeDeal.ts 22572 bytes, sha256 a11403585f7e3a679a5920f19f67e948eb185741ddda0778559278a0cc34167f; closingReadiness.ts 9206 bytes, sha256 0b427cb841e126a44510728bd6b9fc0edca74a3d345a9d00dcf1f0f71803846a; dealSettlementFigures.ts 18764 bytes, sha256 283816e2d45fdcb76f687b0d15a47e0827288c70af02daa0072e3773cdd96931. The three pins were recomputed from the LF-normalized source. Independent certification is required on the exact renewed revision.

## SCRUM-613 approval excess posting leg

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-613 (comments 25968 and 25987). The refusal of every deal whose approval has an excess is replaced by the posting leg: `closingReadinessInputsOrRefusal` now calls `approvalExcessRefusal` (a new module) and returns the specific coded reason for a shape the leg cannot carry, so finalize, the readiness read and the payment to the finance company refuse the same way before any write, and a deal with no excess passes untouched. `finalizeDeal.ts` no longer calls the removed `assertApprovalExcessPostable` and passes the plan's excess into the sale payload. Previous postimages (the SCRUM-613 approved financing amount renewal above): closingReadiness.ts 9530 bytes, sha256 464416cce1d49d1a93fae84ac7acdf83afdc9cd98dc21831ecba905c7996a55d; finalizeDeal.ts 22849 bytes, sha256 6261d6c1488bb1060b44b0721ea129c537862c21365934ff64e7619df0fb2448. Both pins were recomputed from the LF-normalized source. Independent certification is required on the exact renewed revision.

## SCRUM-998 item 17 forward dialog deposit split

The owner's standing authorization for protected-file changes covers this renewal; the change is the SCRUM-998 item 17 presentation fix. `convex/domains/deal/cockpitMoney.ts` gains one import, a `forwardDepositSplit(...)` call over the application's own `forwardDepositPortionMinor` and `approvalExcessMinor`, `money.forward.depositMinor` now read from the split's `depositForwardedMinor` (the same value as before: the stored H - E), and a new read-only `money.forward.approvalExcessMinor` (E). No posting, validation, permission or route changed. Reviewer statement: orchestrator session 4f09d765-aabe-4b6e-9019-5752aa4aebdf reviewed the diff origin/main...HEAD of that file (one import, the `forwardDepositSplit(...)` call, `forward.depositMinor` now `depositForwardedMinor`, new `forward.approvalExcessMinor`). Previous postimage: cockpitMoney.ts 23300 bytes, sha256 858a600d4e4dbce6647390751421562a63d2ae25f263fcb2e950f78ec81ec764. Both constants were recomputed from the LF-normalized file with the pin test's own normalization. Independent certification is required on the exact renewed revision.

## SCRUM-967 additional quote receipts

The owner's standing authorization for protected-file changes covers this renewal. The application detail read scopes deposits to the dealership and buyer and adds the current eligible quote ID. Handover checks for a pending request before sealing first-payment proof. Deals with a positive first payment and no applicable lender proof verify the amount held by the dealership. Deals without an agreed first payment keep the existing reservation disposition at settlement. Already recorded handovers keep the first-payment proof rule they were sealed under. Both full-file pins were recomputed from the LF-normalized source. A later behaviour-preserving refactor changed these two files only at their calls to the deposit guard helpers, which now take named options and read a kind-discriminated intake result; both pins were recomputed again from the LF-normalized source. Independent certification is required on the exact renewed revision. [SCRUM-967](https://autoflowdealer.atlassian.net/browse/SCRUM-967)

## SCRUM-1017 settlement route fixed after handover

The owner directed this change in Jira SCRUM-1017 (ruling 2026-11-26, comment 26114): late first-payment confirmation stays blocked, so the route-switch bypass behind production deal D-000009 is closed instead. `setSupplierSettlementRoute` (settlementRouting.ts) refuses a route change once `vehicleHandoverAt` is set, before any write or audit row; the application detail read (applicationReads.ts) returns `canChangeSettlementRoute` so the screen can lock the control. Previous postimages: applicationReads.ts 13629 bytes, sha256 db860d569f72310e31f7a4c15b2cacc5ccde0dab001b9da6bc48f7a41f4ebdd2; settlementRouting.ts 16665 bytes, sha256 908afc953eeced135c132f7dff3b766914e4249945d582c51c2cd11ceb41e14a. Both pins were recomputed from the LF-normalized source. Independent certification is required on the exact renewed revision.

## SCRUM-968 cash deal approved balance (PR 1, backend, dark)

The owner's standing authorization for protected-file changes covers this renewal; the owner directed this change in Jira SCRUM-968 (cash deals must work with no blockers, 2026-12-02; owner self-approval on cash deals, comment 26609), and the coordinator recorded the renewal in comment 26627. Three protected files change. `applicationStatus.ts`: the refusal of approving one's own application stands down for the system OWNER, on a session that is not impersonated, when the deal's mode (the application's, else its quote's) is CASH; that approval sets `approvedAsOwnerSelf` and writes the audit action `APPROVE_OWN_CASH_APPLICATION`, and every later approval clears the flag. It reads no pilot switch, so it is live on deploy. `expectedPayment.ts`: a cash application may register its promised payment date before handover only while the approved-balance switch is enabled; with the shipped switch (`CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED` true) nothing changes. `handover.ts`: before a handover is written, a cash application with a balance above zero is refused with `CASH_HANDOVER_BALANCE_UNAPPROVED` unless exactly one valid approved balance covers it; an approval never counts while the balance switch is disabled, and the whole check stands down when the pay-first switch `CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED` is off. Pay-first ships on, so this refusal is live on deploy. Nothing else changed in the three files. Previous postimages: applicationStatus.ts 15216 bytes, sha256 507e125e33c2b0dd7174735fe3deaf4c3f2d472b35cfed21f312dfad2e3d9672; expectedPayment.ts 13730 bytes, sha256 9f570d0ea2e5f76dfa005b1eee8d85018fd282ba5b8c3c97d9bc93a6981082a1; handover.ts 12639 bytes, sha256 862a78f4caff57e94c9bf34b62c511c93f302bf1148e66df2f61b4a5c1244c18. The three pins were recomputed from the LF-normalized source. Reviewer statement: both review seats compared the three files with origin/main as a whole at 88a052876 and gave these descriptions; the descriptions above are theirs. Independent certification is required on the exact renewed revision.

## SCRUM-1067 manual finance company stage rail

The owner directed this change in Jira SCRUM-1067 (ruling 2026-11-30, comment 26402): the finance company "Other" must work end to end, as if it were any configured company. `readCockpitWorkflow` in `convex/domains/deal/cockpitWorkflow.ts` imports the manual-letter helpers (`isManualFinanceApplication`, `isManualLetterUnitIntact`) and passes the new `manualFinanceLetter` stage fact to `deriveDealStages` (16 added lines); it is undefined for a configured deal, so a configured deal keeps its rail. Previous postimage: 6606 bytes, sha256 52450397fa36c42ac37c885dd791745d2eef4243d6f314faaed1e1bbaeac19a9. The pin was recomputed from the LF-normalized source. Reviewed by both seats at ebdf45a91; independent certification is required on the exact renewed revision.

## convex/applications.ts

~~~~text
/**
       * Immutable for a structural reason, not an architectural one: it carries
       * seven historical non-indexed query filters that predate the repository's
       * Convex lint rule, and that guard evaluates the whole projected file.
       *
       * ⚠️ WHAT THIS FILE'S DELTA ACTUALLY IS, relative to the branch this PR
       * merges into — stated because the shorter story is misleading.
       *
       * Against `origin/main` this file differs by **32 insertions and 4
       * deletions**, not by one token:
       *
       *   1. `pendingDepositResolution` is extracted into an exported function
       *      from logic previously inlined in `applications.list`, and `list`
       *      now calls it. Behaviour-preserving, covered by
       *      `applications.test.ts` and `dealWorkspace.test.ts`.
       *   2. `dealCockpit`'s payload gains two additive fields,
       *      `documentRulesApply` and `supplierDisbursementConfirmedAt`.
       *
       * The "one token" description is true only against `fa9d48d09` on the
       * parked `agent/scrum-215-unified-deal-p0-p3` branch — a lineage that is
       * NOT an ancestor of main and whose combined candidate failed review. That
       * framing understated the reviewable surface roughly thirtyfold and lent
       * an owner authorization, granted for one token, to content that
       * authorization never covered. Read the 32 lines; do not take this
       * comment's word for their pedigree.
       *
       * -- RENEWAL 2026-09-08 - SCRUM-57 ---------------------------------
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  214777
       *   sha256: 2ae2518ea68d67d320a19d76402f55683d8030e1e10284ef86af2c9ad560eab6
       *
       * Renewed because SCRUM-57 makes economic command identity mandatory, and
       * five mutations in this file are economic. The delta is five hunks of one
       * shape - `idempotencyKey: v.optional(v.string())` becomes `v.string()` and
       * `economic: true` is added to the `runWithIdempotency` args - for
       * `cancelApplication`, `finalizeDeal`, `confirmDisbursement`,
       * `confirmSupplierDisbursement` and `amendSupplierDisbursementAdvice`, plus
       * a `fingerprint` for `finalizeDeal`, which previously had none.
       *
       * No control flow, query, predicate or `ctx.db` access changed, so none of
       * the constructs this ratchet exists to catch are touched by the delta.
       * Read the five hunks; do not take this note's word for their scope.
       *
       * Renewed under explicit owner authorization for SCRUM-57's integration
       * repair, with the instruction that the pin must not be weakened, bypassed,
       * deleted, generalized or made vacuous to obtain a green check. It was not:
       * this is still an exact byte + sha256 pin on the same two files, the
       * negative control below is untouched, and normalization and the bare-CR
       * rejection are unchanged. Cross-lane notice to the owning ratchet lane was
       * posted BEFORE this change - Jira SCRUM-215 `c18246`.
       *
       * Both constants were recomputed FROM THE FILE, with this test's own
       * normalization, not copied from a report or a Jira comment.
       *
       * -- RENEWAL 2026-09-11 - SCRUM-241 (in the SCRUM-313 RC lane) --------
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  215115
       *   sha256: 65cfe8d241f2e745e5b8e93cd2493d499dd49fb822e091c9d90ef1c15bd5501f
       *
       * Renewed because SCRUM-241's canonical correction (owner-proxy c19230,
       * SCRUM-313 c19303) changes what `confirmDisbursement` settles and what
       * `finalizeDeal` accepts. Three hunks: a new `proveFinanceReceiptAuthority`
       * helper that loads the deal's finance-company receivable by
       * `by_org_source` and refuses on missing, foreign, non-OPEN, already
       * allocated or contradictory records BEFORE any write; `finalizeDeal`
       * refusing a pinned `economicsCurrency` that no longer equals the
       * organisation's currency; and `confirmDisbursement` settling the proved
       * figure in the receivable's own currency instead of the caller's amount
       * in the organisation's current currency, with the `min(outstanding,
       * caller)` allocation and the create-a-receivable-here fallback removed.
       * The new `ctx.db` access is one indexed `.unique()` read in the helper.
       * Read the three hunks; do not take this note's word for their scope.
       *
       * Renewed under the explicit owner-proxy authorization above, with the
       * same instruction: the pin is not weakened, bypassed, deleted,
       * generalized or made vacuous. Same exact byte + sha256 pin, same negative
       * control, same normalization and bare-CR rejection. Both constants were
       * recomputed FROM THE FILE with this test's own normalization.
       *
       * -- RENEWAL 2026-09-14 - SCRUM-116 (in the SCRUM-83/321 lane, PR #303) --
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  220303
       *   sha256: fc4a12211280087bd25a9b5a1305aabaa6976289bd5586f759697a9158e1e72c
       *
       * Renewed because an unsettled appraisal gap was enforced by the stage
       * rail alone: `registerVehicleHandover` and `finalizeDeal` never asked,
       * and handover seals the deal against `resolveAppraisalGap`. The delta is
       * exactly two hunks: one import name (`assertAppraisalGapSettledToAdvance`
       * from `./utils/financingEconomics`) and one call to it, with a three-line
       * comment, appended as the last check of `assertDealerEconomicsReady` —
       * the precondition BOTH mutations already run before their first write.
       * The refusal itself, its allowlist and its message live in the unpinned
       * utils module. No new control flow, query, predicate, permission check
       * or `ctx.db` access in this file. Read the two hunks; do not take this
       * note's word for their scope.
       *
       * Authorized by the implementing session's owner-side instruction of
       * 2026-09-14 ("add a minimal server-side refusal ... if the byte pin must
       * move, use the existing measured pin-renewal governance and disclose
       * it; do not weaken #305 boundaries"), disclosed on Jira SCRUM-117 /
       * SCRUM-83 and in #scrum-215 with the cross-lane notice to the ratchet
       * lane (AF-65). The pin is not weakened, bypassed, deleted, generalized
       * or made vacuous: same exact byte + sha256 pin, same negative control,
       * same normalization and bare-CR rejection. Both constants were
       * recomputed FROM THE FILE with this test's own normalization.
       * `convex/dealWorkspace.ts` is untouched.
       *
       * -- RENEWAL 2026-09-14 (2) - fee-template cap (SCRUM-83/321 lane, PR #303) --
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  220628
       *   sha256: dacdbfc9682687836350415a0fd4a4fa381c0900956c1c93576f96eab6b1103a
       *
       * Renewed because finance-company configuration needed a bounded policy
       * that reserves room below `MAX_LIVE_DEAL_FEE_LINES` for a deal's
       * additional costs, and `createFromQuote` could otherwise freeze a newly
       * noncompliant company policy onto an application. The delta is exactly
       * two hunks: one import (`assertFeeTemplatesWithinLimit` from
       * `./utils/dealCostLimits`) and one call to it on the snapshot just built,
       * with its comment, before the version-row read and before any write. The
       * limit, its message and its sibling checks on the company writers live
       * in the unpinned modules. No new control flow of its own,
       * no query, predicate, permission check or `ctx.db` access in this file.
       * Read the two hunks; do not take this note's word for their scope.
       *
       * Made under the same owner-side instruction as the entry above ("if
       * the byte pin must move, use the existing measured pin-renewal
       * governance and disclose it; do not weaken #305 boundaries"), in
       * response to the owner-proxy's preflight finding of 2026-09-14 that the
       * live-line cap made an oversized policy a dead end. This renewal is
       * part of the candidate evidence to disclose on Jira SCRUM-117 and in
       * #scrum-215 before merge. The pin is not
       * weakened, bypassed, deleted, generalized or made vacuous: same exact
       * byte + sha256 pin, same negative control, same normalization and
       * bare-CR rejection. Both constants were recomputed FROM THE FILE with
       * this test's own normalization. `convex/dealWorkspace.ts` is untouched.
       *
       * -- RENEWAL 2026-09-15 - supplier settlement on a DISPUTED claim (PR #310) --
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  221281
       *   sha256: 62928d43246a13a21bf5877451a7ac3c3c897b76b98610505091ecd1fa9a0f92
       *
       * Renewed because the deal cockpit had to say whether "Settle supplier"
       * may be recorded NOW from the same claim `recordReceipt` refuses on, so
       * a DISPUTED claim is withheld by the server's own verdict rather than
       * inferred by the client. The delta is exactly two hunks, 13 insertions
       * and 0 deletions (`ac9e7acc4` vs `35e99a2ed`): one import name
       * (`supplierReceiptActionability` from `./utils/financingEconomics`)
       * and one additive `supplierReceipt` field on `buildCockpitMoney`'s
       * payload, with its comment, computed by that helper from values the
       * function already held (`routeKnown`, `settlesDirect`, the supplier
       * claim's id and status, the supplier obligation). The decision itself
       * lives in the unpinned utils module. No new query, control flow,
       * predicate, permission check, export, workflow behavior or `ctx.db`
       * access in this file. Read the two hunks; do not take this note's
       * word for their scope.
       *
       * Made under the same owner-side instruction as the entries above ("if
       * the byte pin must move, use the existing measured pin-renewal
       * governance and disclose it; do not weaken #305 boundaries"), on the
       * reviewed change PR #310 carries; its unit-and-integration run passed
       * 5432 tests and failed only this pin. The pin is not weakened,
       * bypassed, deleted, generalized or made vacuous: same exact byte +
       * sha256 pin, same negative control, same normalization and bare-CR
       * rejection. Both constants were recomputed FROM THE FILE with this
       * test's own normalization. `convex/dealWorkspace.ts` is untouched.
       *
       * -- RENEWAL 2026-09-15 (2) - gap composition boundary (PR #314 R6) --
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  221884
       *   sha256: 6b1fe634ed1273704be0c6e050d3c7d47a6ccc8f228d826679c20497f9506c48
       *
       * Renewed because `buildCockpitMoney` composed the customer's gap
       * contribution inline — `(cash ?? 0) + (instalments ?? 0)` — so two
       * individually corrupt components (−100 + 200) cancelled into a safe
       * operand before any validation saw them (Codex gpt-5.6-sol HIGH on
       * PR #314 at `21bfcb812`). The delta is exactly three hunks, 11
       * insertions and 8 deletions: one import name
       * (`composeCustomerGapToDealer` from `./utils/financingEconomics`), one
       * local (`customerGapToDealer`) computed by that helper from the
       * application row the function already held, with the management
       * profit becoming `CorruptInput` when the composition is unreadable and
       * the existing `deriveManagementProfit` call otherwise, and that call's
       * `customerDirectToDealerMinor` reading the composed amount instead of
       * the inline sum. The validation itself lives in the unpinned utils
       * module. No new query, permission check, export, workflow behavior or
       * `ctx.db` access in this file. Read the three hunks; do not take this
       * note's word for their scope.
       *
       * Made under the same owner-side instruction as the entries above ("if
       * the byte pin must move, use the existing measured pin-renewal
       * governance and disclose it; do not weaken #305 boundaries"). The pin
       * is not weakened, bypassed, deleted, generalized or made vacuous: same
       * exact byte + sha256 pin, same negative control, same normalization
       * and bare-CR rejection. Both constants were recomputed FROM THE FILE
       * with this test's own normalization. `convex/dealWorkspace.ts` is
       * untouched.
       *
       * -- RENEWAL 2026-09-15 (3) - open custody blocks cancellation (AF-80) --
       *
       * Previous reviewed postimage, superseded by this entry:
       *
       *   bytes:  222110
       *   sha256: 2f0a3a2ae5e762105c305153719398a029a8b82cf5e14022ab4f52ff843d8251
       *
       * Renewed because employee cash custody now POSTS to the ledger
       * (DEAL_CUSTODY_CLEARING), and ACC-3 requires every un-happen path of
       * that spend to be handled or refused: `cancelApplication` refused
       * nothing about custody, so a cancelled deal could strand cash in an
       * employee's pocket on a record nothing offers actions on. The delta is
       * exactly three hunks, 22 insertions and 2 deletions: (1) two imports
       * (`loadCustodyRecords` from `./utils/settlementDeductions`, the
       * bounded custody loader every custody writer already uses, and
       * `financedSaleRecognitionDate` beside `resolveFinancedSalePlan`);
       * (2) one guard inside `cancelApplication`'s idempotent section, after
       * the already-CANCELLED early return and before the APPROVED permission
       * escalation, that loads the deal's custody records and throws while
       * any is OPEN — a CLOSED custody record is deliberately untouched, the
       * costs the employee really paid stay posted; (3) `finalizeDeal`'s
       * `completeSale` call dates the sale from
       * `financedSaleRecognitionDate(app, Date.now())` — the legal invoice's
       * date where one is recorded — instead of the bare wall clock, so the
       * period the sale's journal lands in is the one the invoice names
       * (owner-proxy finding on f1cca: `legalInvoiceDate` was documented to
       * decide the revenue period while the sale was dated at finalization).
       * No new query shape beyond the shared loader, no new export, no other
       * workflow behavior changed. Read the three hunks; do not take this
       * note's word for their scope.
       *
       * Same governance as the entries above: the pin is not weakened,
       * bypassed, deleted, generalized or made vacuous. Both constants were
       * recomputed FROM THE FILE with this test's own normalization.
       * `convex/dealWorkspace.ts` is untouched.
       *
       * -- RENEWAL 2026-09-25 - SCRUM-372 vehicle card (PR #338) ------------
       *
       * Previous reviewed postimage, superseded by this entry (single fee
       * authority renewal, S1-R3-H1..S1-R6-H1):
       *
       *   bytes:  236603
       *   sha256: d8082f5de2e49bd535ab41ca5894c48076fc20db40da474b2dd6b50eccd100a4
       *
       * Renewed because the deal cockpit's vehicle card needs the car's
       * identifying attributes. The delta is exactly two hunks, 4 insertions
       * and 0 deletions: (1) one import, `projectDealVehicleProfile` from
       * `./utils/dealVehicleProfile`; (2) in `dealCockpit`, one call to it
       * after the existing `Promise.all` on the vehicle row ALREADY loaded
       * there, and one additive payload field `profile` (with its comment)
       * inside the existing `vehicle` object. The helper lives in its own file:
       * it re-checks org and soft-delete and returns a six-field allowlist.
       * No new `ctx.db` access, query, index, predicate, mutation or control
       * flow in this file. Read the two hunks; do not take this note's word for
       * their scope.
       *
       * Renewed under the owner's standing autonomous authorization of
       * 2026-09-25; cross-lane notice posted BEFORE this change - Jira
       * SCRUM-215 `c20752`. Same governance as the entries above: the pin is
       * not weakened, bypassed, deleted, generalized or made vacuous. Both
       * constants were recomputed FROM THE FILE with this test's own
       * normalization.
       *
       * -- RENEWAL 2026-09-25 (2) - SCRUM-372 vehicle-card permission ------
       *
       * Previous reviewed postimage, superseded by this entry (the vehicle
       * card renewal just above):
       *
       *   bytes:  236882
       *   sha256: c46543e1803dff7d1e98bd4e377979c64eef8080e41f5f45d0fdc20bf955ef14
       *
       * Renewed because the card must follow VIEW_VEHICLES, not VIEW_SALES
       * (CodeRabbit on PR #338, accepted: a custom role can hold VIEW_SALES
       * without VIEW_VEHICLES). The delta is exactly one hunk in
       * `dealCockpit`, 3 insertions and 1 deletion: `canViewVehicles` is
       * derived from the `role` `requireTenantAuth` already returned, in the
       * neighbouring `canSeeMoney` idiom, and passed to
       * `projectDealVehicleProfile`, which returns null without it. It only
       * narrows what is returned. No new `ctx.db` access, query, index,
       * predicate, mutation or export. Cross-lane notice posted BEFORE this
       * change - Jira SCRUM-215 `c20763`. Same governance; both constants
       * recomputed FROM THE FILE with this test's own normalization.
       *
       * -- RENEWAL 2026-09-26 - SCRUM-37 tenant read boundary (PR #343) ------
       *
       * Previous reviewed postimage, superseded by this entry (the SCRUM-372
       * vehicle-card permission renewal just above):
       *
       *   bytes:  237014
       *   sha256: 9c353ded4a1154f7cd9095b2de2d984c86b681168161153f216ec0bbfadd2fbc
       *
       * Renewed because `getLog` read any organization's application status
       * history: membership of `args.orgId` proved nothing about
       * `args.applicationId`, so notes and actor names crossed tenants. The
       * delta is exactly two hunks, 23 insertions and 9 deletions: (1)
       * `getLog` proves the application with the existing `requireOwnedRow`
       * (already imported; missing and foreign refuse identically) and keeps
       * only log rows stamped with `args.orgId`; (2) `dealCockpit`'s
       * timeline, whose parent was already owned, keeps only rows stamped
       * with `args.orgId` before the actor lookup. No new import, export,
       * write, permission check or query shape: the same `by_application`
       * reads, narrowed in memory. Read the two hunks; do not take this
       * note's word for their scope.
       *
       * Made under the owner's standing full-authority directive of
       * 2026-09-26, with the cross-lane notice posted to the ratchet lane
       * BEFORE the change (Jira SCRUM-215 c20828, #scrum-215). Sol 6 and
       * Sonnet xhigh approved the code at `3d3443839`; Sol certified this
       * renewal against main `3866c8505` at `6af70d714`, and it was rebased
       * onto the SCRUM-372 renewals when #338 merged. The pin is not
       * weakened, bypassed, deleted, generalized or made vacuous: same exact
       * byte + sha256 pin, same negative control, same normalization and
       * bare-CR rejection. Both constants were recomputed FROM THE FILE with
       * this test's own normalization. `convex/dealWorkspace.ts` is untouched.
       *
       * A /simplify pass (owner rule 2026-09-27) then shortened only the two
       * hunks' comments (27 -> 23 insertions); every code line is unchanged.
       * Superseded pin for that step: 237857 / 7dfb02c2...0004674.
       *
       * -- RENEWAL 2026-09-27 - SCRUM-260 profit approval at the commit (PR #347)
       *
       * Previous reviewed postimage, superseded by this entry (the SCRUM-37
       * renewal just above):
       *
       *   bytes:  237565
       *   sha256: 0ed573139b3ba16ff5dee2d557ae3c6aab51b8ac385b102776545bfbd915b6d6
       *
       * Renewed because the minimum-profit approval moved from a quote-time
       * re-check in `finalizeDeal` to `completeSale`'s shared boundary
       * (utils/saleCompletion.ts), which proves it against the price the sale
       * persists for all four sale doors. The delta is exactly two hunks, 3
       * insertions and 14 deletions: (1) the now-unused import of
       * `assertProfitApproved` / `quoteModeRequiresMinimumProfit` is removed;
       * (2) the `finalizeDeal` block that re-checked `quote.desiredProfit` is
       * replaced by a three-line comment pointing at the shared boundary. No
       * new `ctx.db` access, query, index, mutation, import or export. Read
       * the two hunks; do not take this note's word for their scope.
       *
       * Made under the owner's standing full-authority directive of
       * 2026-09-26, with the cross-lane notice posted BEFORE the change (Jira
       * SCRUM-215 c20962). The SCRUM-260 code was certified by Sol 6 at
       * `4bcc1ea08` and rebased onto main `a1a0abd64` when #343 merged. Same
       * governance: not weakened, bypassed, deleted, generalized or made
       * vacuous. Both constants were recomputed FROM THE FILE with this
       * test's own normalization. `convex/dealWorkspace.ts` is untouched.
       *
       * -- RENEWAL 2026-09-27 (2) - SCRUM-373 D2 quote first-payment correction
       *
       * Previous reviewed postimage, superseded by this entry (the SCRUM-260
       * renewal just above):
       *
       *   bytes:  236998
       *   sha256: ec1c71d89d14d3ea9a545c1fe60ba76ecaa219504da113af3e975191f33132ed
       *
       * Renewed so the cockpit can say whether the approver may apply the
       * quote's first payment to a deal whose recorded split zeroed it. The
       * delta is three hunks, 36 insertions and 4 deletions: (1) imports of
       * `mayCorrectFirstPayment`, `quoteDownPaymentMinor` and
       * `firstPaymentCorrectionBlock` (and `mayEstablishAppliedLtv` dropped from
       * the projection import); (2) `dealCockpit` also destructures
       * `user` from its existing `requireTenantAuth` call, permissions
       * unchanged; (3) `dealCockpit` returns a money-gated
       * `firstPaymentCorrection` (null when `!canSeeMoney`), reading the quote
       * only once the cheaper conditions pass. No mutation, write, index or
       * permission change. Read the three hunks; do not take this note's word
       * for their scope.
       *
       * Amended once inside the same PR (CodeRabbit, #349): the cockpit's offer
       * read `mayEstablishAppliedLtv` while the action renders only for holders of
       * VIEW_FINANCE_APPLICATIONS, so the offer now reads `mayCorrectFirstPayment`,
       * the same permission list the mutation requires. Superseded pin for that
       * step: 238613 / 446e8979c307456bc4ae53dd26c50081c6654573a06a656c3aa8d74bd8782dca.
       *
       * Cross-lane notices posted BEFORE each change (Jira SCRUM-215 c20972, c20975),
       * under the owner's standing full-authority directive of 2026-09-26.
       * Same governance: not weakened, bypassed, deleted, generalized or made
       * vacuous. Both constants were recomputed FROM THE FILE with this test's
       * own normalization.
       *
       * -- RENEWAL 2026-09-27 (3) - SCRUM-404 record the calculated quotation at creation
       *
       * Previous reviewed postimage, superseded by this entry (the SCRUM-373 D2
       * renewal just above, as amended):
       *
       *   bytes:  238609
       *   sha256: fd9e75cde3446c86aea41878b9a3280d894ba39c431546bc1277f66477b1af8a
       *
       * Renewed so starting a finance application from a configured-company
       * quote can record the AutoFlow-calculated quotation the operator was
       * shown, in the same transaction. The delta, 87 insertions and 108
       * deletions: (1) imports — `mayRecordSubmittedQuotation` from the
       * projection, `applySubmittedQuotation` / `assertQuotationRecordAuthority`
       * from `./financingEconomics`, the two `./utils/creationEconomics`
       * resolvers (`resolveCreationRuleSnapshot`, `resolveCreationEconomicsInputs`);
       * the now-unused `buildRuleSnapshot` / `assertFeeTemplatesWithinLimit`
       * imports dropped; (2) `resolveExpectedExecutionFeesMinor` MOVED unchanged
       * to `convex/utils/creationEconomics.ts` (its one importer outside this
       * file, a test, now imports it from there); (3) `createFromQuote` takes an
       * optional `confirmedCalculatedQuotationMinor`, refused up front unless
       * the caller holds `create:finance_application` and would pass the
       * recorder's own authority check; (4) the rule snapshot and the
       * target / first payment / fees inputs now come from the shared
       * `resolveCreationRuleSnapshot` / `resolveCreationEconomicsInputs`, the
       * same helpers the new `previewCreationQuotation` query reads, so the
       * preview and the creation cannot compute different inputs, and
       * `repairQuoteEconomicsLineage` reads the same resolver (its NaN price
       * check now runs before the fee-authority check); (5) after
       * the application and its side effects are written, a confirmed figure is
       * recorded through `applySubmittedQuotation` (`recordedVia:
       * "DEAL_CREATION"`), whose refusal rolls the whole creation back. Without
       * the new argument the mutation behaves exactly as before. No index,
       * schema table or permission change. Read the hunks; do not take this
       * note's word for their scope.
       *
       * Same governance: not weakened, bypassed, deleted, generalized or made
       * vacuous. Both constants were recomputed FROM THE FILE with this test's
       * own normalization.
       *
       * -- RENEWAL 2026-09-28 - SCRUM-407 automatic closing readiness
       *
       * Previous reviewed postimage, superseded by this entry (the SCRUM-404
       * renewal just above):
       *
       *   bytes:  237715
       *   sha256: 530717160b2680b182a29f67a16d85853a4f9f16ec8e5a5f326fe16f2323ef5f
       *
       * Renewed for the owner's SCRUM-407 rulings: the manual closing
       * checklist is removed and accounting readiness becomes an automatic
       * check; finalizing a financed deal is for accountants only. The delta,
       * 98 insertions and 70 deletions: (1) `assertFinancedFinalizationEvidence`
       * — the `accountingClassification === "CLASSIFIED"` stamp gate and the
       * remittance-known check beside it — is DELETED; finalization now re-runs
       * the shared evaluator (`evaluateClosingReadiness`, inside
       * `resolveFinancedSalePlan`), which carries the remittance check itself
       * and adds the custody OPEN / closed-unbalanced checks for every route;
       * (2) `finalizeDeal` requires `confirm:finance_disbursement` instead of
       * `finalize:financed_deal`; (3) a new read-only query
       * `getClosingReadiness` (view:finance_applications + `requireOwnedRow`)
       * serves the same evaluator's verdict, with reasons and figures
       * withheld below owner / view:finance (the SCRUM-117 boundary sweep
       * covers it); (4) the import from `./utils/financedSaleRecognition`
       * widened to the evaluator and its types. No schema, index or other
       * mutation's permission changes. NOT yet reviewed by an independent
       * seat at the time of this renewal — the renewal records the author's
       * change, not a review verdict. Read the hunks; do not take this note's
       * word for their scope.
       *
       * Same governance: not weakened, bypassed, deleted, generalized or made
       * vacuous. Both constants were recomputed FROM THE FILE with this test's
       * own normalization.
       *
       * -- RENEWAL 2026-09-28 (2) - SCRUM-407 /simplify cleanup
       *
       * Previous postimage, superseded by this entry (the SCRUM-407 renewal
       * just above):
       *
       *   bytes:  238688
       *   sha256: 2f26139b5a495584db7597b6fdd0638a186649d78f47e105614d122208c8c8f6
       *
       * The delta, 56 insertions and 43 deletions: (1) a new private helper
       * `closingReadinessInputs` derives the settlement route and the currency
       * for BOTH `getClosingReadiness` and `finalizeDeal`, and now carries
       * `finalizeDeal`'s existing deal-currency vs org-currency refusal
       * (SCRUM-241), moved verbatim, so the query reports that deal as
       * UNAVAILABLE instead of READY while the door refuses it (P1.4 "one
       * evaluator"; failing-first test in sn31CurrencyMismatchRepro.test.ts);
       * (2) `getClosingReadiness` uses `mayReadFinanceEconomics` (the same
       * owner-or-view:finance rule it spelled out by hand), computes the
       * open/closed test once, and no longer returns the unused `figures`
       * block; (3) the import gains `mayReadFinanceEconomics`. The door's
       * permission, the order of its refusals and every refusal message are
       * unchanged. NOT yet reviewed by an independent seat at the time of
       * this renewal. Read the hunks; do not take this note's word for their
       * scope.
       *
       * -- RENEWAL 2026-09-28 (3) - SCRUM-407 review round 1 (doc comment only)
       *
       * Previous postimage, superseded by this entry (the /simplify renewal
       * just above; Sol 6 CERTIFIED the head carrying it, 13b5ee5b7):
       *
       *   bytes:  238873
       *   sha256: 4de5f5712a57aad5f095d98bd95428e6205f0a157a340d2b3a358dae5d82f9be
       *
       * The delta is the `getClosingReadiness` doc comment ONLY (Sonnet F2):
       * it no longer claims the screen and the server "cannot disagree"
       * without qualification — it scopes that to the closing-evidence checks
       * and names the finalize preconditions the query does not cover — and
       * it drops the reference to the `figures` block /simplify removed. No
       * code line changed. Read the hunk; do not take this note's word for it.
       *
       * Same governance: not weakened, bypassed, deleted, generalized or made
       * vacuous. Both constants were recomputed FROM THE FILE with this test's
       * own normalization.
       *
       * -- RENEWAL 2026-09-28 (4) - SCRUM-407 Sonar S3358 + CodeRabbit #352
       *
       * Previous postimage, superseded by this entry (renewal (3) just above;
       * Sol 6 CERTIFIED the head carrying it, d1610a4f0):
       *
       *   bytes:  239345
       *   sha256: 3a76a51eaea169d1cae957ac278f2fcba6e15c2aa60e46d38a2391ebeb52ca98
       *
       * The delta is confined to `getClosingReadiness`, a read-only query:
       * (1) Sonar S3358 — the nested ternary choosing a check's `reason` is
       * one ternary with the same three outcomes (null stays null; a finance
       * reader gets the reason; anyone else gets the withheld text);
       * (2) CodeRabbit #352 — a verdict that cannot be formed now returns
       * `unavailableReason`: the evaluator's own refusal for a finance
       * reader, the new `WITHHELD_UNAVAILABLE_READINESS_REASON` sentence for
       * anyone else. No mutation, door, permission, refusal or finalize
       * message changed. Read the hunks; do not take this note's word for
       * them. Same governance; both constants recomputed FROM THE FILE with
       * this test's own normalization.
       *
       * -- RENEWAL 2026-09-28 (5) - SCRUM-414 readiness reason codes
       *
       * Previous postimage, superseded by this entry (renewal (4) just above,
       * PR #352 head 615dc7995):
       *
       *   bytes:  239908
       *   sha256: c573d153b751c3b0e1860d0eebb2f294fc36aac0f91883cec4b51f2a530ad8b9
       *
       * The delta is confined to `getClosingReadiness` (read-only) and its
       * private input helper: (1) `closingReadinessInputs` now delegates to a
       * new private `closingReadinessInputsOrRefusal`, which returns the same
       * two refusals as coded reasons instead of throwing; the wrapper throws
       * the IDENTICAL English sentence, so `finalizeDeal`'s refusal text and
       * order are unchanged; (2) each check is served through
       * `closingReadinessCheckView`, adding `reasonCode` and (finance tier
       * only) `reasonParams`; below the finance tier the reason is the
       * per-check `WITHHELD_<KEY>` code with NO params and the existing plain
       * sentence (redaction test in financedConsignedSettlement.test.ts,
       * mutation-proven); (3) `unavailableReasonCode`/`unavailableReasonParams`
       * beside `unavailableReason`, withheld the same way; (4) type imports
       * from `../lib/closingReadinessReasonCodes`. No mutation, permission,
       * schema or index changed. NOT yet reviewed by an independent seat at
       * the time of this renewal. Read the hunks; do not take this note's
       * word for them. Same governance; both constants recomputed FROM THE
       * FILE with this test's own normalization.
       *
       * -- RENEWAL 2026-09-28 (6) - SCRUM-414 /simplify pass
       *
       * Previous postimage, superseded by this entry (renewal (5) just above,
       * branch head af22ec428):
       *
       *   bytes:  243398
       *   sha256: e1ce2d649656ca3cfe4e134acad649fef6a899bee387d4d976d706bde878c200
       *
       * The delta, 72 insertions and 91 deletions, is confined to
       * `getClosingReadiness` (read-only), its private input helper, and ONE
       * line of `finalizeDeal`: (1) the private `closingReadinessInputs`
       * wrapper is deleted; `finalizeDeal` calls
       * `closingReadinessInputsOrRefusal` and throws its refusal with
       * `closingRefusalError`, so the two input refusals (unsupported
       * denomination, currency drift) carry the same `{ message, code,
       * params? }` payload as the evaluator's refusals instead of a plain
       * string. The English `message` is the IDENTICAL sentence, thrown at
       * the same point in the same order; the door's permission and every
       * other refusal are unchanged (failing assertions updated in
       * sn31CurrencyMismatchRepro / scrum241FinanceReceiptAuthority to read
       * `data.message`); (2) the two redaction paths are one pure
       * `redactClosingReason` + one flattening `closingReasonView`; the wire
       * shape (`reason`/`reasonCode`/`reasonParams?`,
       * `unavailableReason`/`unavailableReasonCode`/`unavailableReasonParams?`)
       * is unchanged, the codes are now required in its type; (3) the
       * per-check `WITHHELD_READINESS_REASON` sentences and
       * `WITHHELD_UNAVAILABLE_READINESS_REASON` are deleted (the client
       * translates the WITHHELD_* code; the English left below the finance
       * tier is `WITHHELD_READINESS_REASON_FALLBACK`, which names nothing
       * about the deal), with the orphaned stacked JSDoc above them.
       * Redaction is unchanged in substance: below the finance tier no
       * params and no evaluator text are served (leak mutant re-run: letting
       * params through fails the redaction assertions in
       * financedConsignedSettlement.test.ts and sn31CurrencyMismatchRepro.test.ts;
       * file restored byte-identical). No mutation added, no permission,
       * schema or index changed. NOT yet reviewed by an independent seat at
       * the time of this renewal. Read the hunks; do not take this note's
       * word for them. Same governance; both constants recomputed FROM THE
       * FILE with this test's own normalization.
       *
       * -- RENEWAL 2026-09-28 (7) - SCRUM-414 round-1 review fixes (R1 / S414-RED-1)
       *
       * Previous postimage, superseded by this entry (renewal (6) just above,
       * branch head f3560fdff):
       *
       *   bytes:  241762
       *   sha256: 86230d7a5ccb5359c45faf3e88134a410bb95892b0f7238209e7880e060eb583
       *
       * The delta, 8 insertions and 19 deletions, applies the readiness
       * redaction to `finalizeDeal`'s refusals: (1) the private
       * `redactClosingReason` moves, unchanged in behaviour, to
       * `lib/closingReadinessReasonCodes.ts` so the query and the mutation
       * share ONE pure function (the now-unused `WITHHELD_READINESS_REASON_FALLBACK`
       * / `WithheldClosingReadinessReasonCode` imports go with it);
       * `getClosingReadiness` is otherwise untouched; (2) `finalizeDeal`
       * computes `mayReadMoney = mayReadFinanceEconomics(auth.role)` once,
       * after the unchanged `requireTenantAuth` and before
       * `runWithIdempotency`, and projects the input refusal through
       * `redactClosingReason(…, "WITHHELD_UNAVAILABLE")` before throwing
       * it — still uncaught, at the same point, before any write; (3) it
       * passes `mayReadMoney` to `resolveFinancedSalePlan`, which redacts the
       * evaluator's refusal to its check's WITHHELD code. Finance-tier
       * callers receive byte-identical code/params/English; refusal order and
       * verdicts are unchanged. No permission, schema, index, posting or
       * idempotency change (finalizeRefusalRedaction.test.ts, failing-first
       * and mutation-proven per throw site). NOT yet reviewed by an
       * independent seat at the time of this renewal. Read the hunks; do not
       * take this note's word for them. Same governance; both constants
       * recomputed FROM THE FILE with this test's own normalization.
       *
       * -- RENEWAL 2026-09-29 - SCRUM-443 handover costs paid (readiness carries line ids)
       *
       * Previous postimage, superseded by this entry (renewal (7) just above):
       *
       *   bytes:  241443
       *   sha256: a3c4ff8ede8b112e0fdbb9748eff8daabc32e6829e7cd5a901570ab80e39c2dc
       *
       * The delta, 4 insertions and 1 deletion, passes the new check's
       * `feeIds` through `getClosingReadiness`: the view type gains an optional
       * `feeIds?: string[]` and the mapper forwards it when the evaluator set
       * one (only `HANDOVER_COSTS_PAID` does). Ids only, never an amount or a
       * param. No permission, schema, index, posting or idempotency change;
       * `finalizeDeal` is untouched. NOT yet reviewed by an independent seat
       * at the time of this renewal. Read the hunks; do not take this note's
       * word for them. Same governance; both constants recomputed FROM THE
       * FILE with this test's own normalization.
       */
// Renewed for single fee authority (S1-R3-H1..S1-R6-H1), then for the SCRUM-372 vehicle card and its permission (see RENEWALs 2026-09-25), then for the SCRUM-37 tenant read boundary (RENEWAL 2026-09-26), then for the SCRUM-260 commit-point profit approval and the SCRUM-373 D2 first-payment correction (RENEWALs 2026-09-27), then for SCRUM-404 creation-time quotation recording (RENEWAL 2026-09-27 (3)), then for SCRUM-407 automatic closing readiness (RENEWALs 2026-09-28, 2026-09-28 (2), (3) and (4)), then for SCRUM-414 readiness reason codes (RENEWALs 2026-09-28 (5), (6) and (7)).
// SCRUM-444 RENEWAL 2026-09-29: three additive refusals (finalizeDeal, cancelApplication, updateStatus->REJECTED) via `assertNoPendingDepositRequest`; previous postimage bytes 241443, sha256 a3c4ff8ede8b112e0fdbb9748eff8daabc32e6829e7cd5a901570ab80e39c2dc. Recomputed from the file with this test's own normalization.
// SCRUM-444 RENEWAL 2026-09-29 (2): fix round 2 — `createFromQuote` refuses to adopt a reservation that already holds a deposit (`assertReservationAdoptableWithoutDeposit`); previous postimage bytes 242587, sha256 9756ce0b6cc523161d92d9724e3e2a7e47d30b2ebd4ac28fd2c7206579a218bb. Recomputed from the file with this test's own normalization.
// SCRUM-443 RENEWAL 2026-09-29 (handover costs paid, see the JSDoc entry above), re-applied on top of SCRUM-444 when merging origin/main 06d45b966: git auto-merged convex/applications.ts with no conflict; previous postimages 242976 / 19867f44… (main) and 241662 / d532f1c2… (SCRUM-443 branch). Recomputed from the merged file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-29: finance-company cheque lineage, exact face and lifecycle — `registerExpectedPayment` (face, CHEQUE requires companyId + non-direct route, CLOSED-not-disbursed re-registration), `confirmDisbursement` (exact-face match, refusals before any write), `cancelApplication` (resolves the deal's cheques), `finalizeDeal` (live-cheque check), `setSupplierSettlementRoute` (DIRECT refused while a live FC cheque exists), `dealCockpit` workflow flags, and the new `correctExpectedPayment` / `attestChequeFace` mutations. NOT yet reviewed by an independent seat at the time of this renewal; read the hunks. Previous postimage bytes 243195, sha256 b42c6e1801d6af32ff2b66f67d46a71f30264f3b9fc7b19cbb17f36412e4e580. Recomputed from the file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-29 (2): batch-fix of the two final seats' findings - confirmDisbursement refuses an unregistered tender (B1) and a non-cheque method over a live FC cheque; registerExpectedPayment on a CLOSED undisbursed deal accepts MANAGE_FINANCE or REGISTER_EXPECTED_PAYMENT (B2); attestChequeFace keeps a required note (B4); the two new mutations load rows through requireOwnedRow (B6); dealCockpit adds chequeNeedsCorrection / chequeFaceAttested workflow flags. NOT yet re-reviewed by an independent seat; read the hunks. Previous postimage bytes 257235, sha256 f8c4cf39ddc0e4e11456de630ceb4cfc3fe929e9d5f0beeab01d042757738881. Recomputed from the file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-29 (3): batch 2 - dealCockpit reads the linked cheque rows once and adds `chequeNeedsAccountingReview` (a CLEARED, undisbursed cheque; `chequeNeedsCorrection` now yields to it), and `registerExpectedPayment` also treats a stored `expectedPaymentMethod` as already registered. NOT yet re-reviewed by an independent seat; read the hunks. Previous postimage bytes 260419, sha256 d4d5157d0fc4aa2335c27aef0f433a30437796b20737b6c834d06298f9b16a47. Recomputed from the file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-29 (4): batch 3 - confirmDisbursement names ANY CLEARED linked cheque (mixed with a live HELD or a RETURNED row) as the accounting-review refusal FIRST, through the new shared hasClearedLinkedCheque (convex/utils/fcCheque.ts), which dealCockpit's chequeNeedsCorrection / chequeNeedsAccountingReview now also use so the screen withholds exactly what the server refuses. NOT yet re-reviewed by an independent seat; read the hunks. Previous postimage bytes 261029, sha256 58e23ba0ddb878b702f26025e9fb470cfa81d17d7850c3891601fe2c0016edf7. Recomputed from the file with this test's own normalization.
// SCRUM-435 RENEWAL 2026-09-29: forward proof. `confirmDisbursement` refuses until the deposit and contribution the dealership owes the finance company are proven on the books (`deriveForwardState`); `cancelApplication` on a CLOSED v2 deal requires FINALIZE_FINANCED_DEAL and CONFIRM_FINANCE_DISBURSEMENT and the same proof; `dealCockpit` exposes the forward STATUS (no amounts) as `forward`; previous postimage bytes 243195, sha256 b42c6e1801d6af32ff2b66f67d46a71f30264f3b9fc7b19cbb17f36412e4e580. Recomputed from the file with this test's own normalization.
// SCRUM-435 RENEWAL 2026-09-29 (2): returned-after-transfer dead end. `dealCockpit` passes one more fact to `deriveDealStages` (`forwardExceptionOpen: forwardProof.returnedExceptionOpen`, 1 insertion) so the transfer stage stays open while a returned payment is owed; previous postimage bytes 247994, sha256 9a69210109ef40519d99e4d92d8db3cf88f2c11e2d093db64b233a2f8f33ba5a. Recomputed from the file with this test's own normalization.
// SCRUM-435 RENEWAL 2026-09-30 (CodeRabbit #376): `mayCancelFinalized` also requires CREATE_FINANCE_APPLICATION, which `cancelApplication` checks at entry (1 insertion, cockpit flag only; no mutation, posting or permission-check change); previous postimage bytes 248058, sha256 7cbb3cdb52357ce09b306eb57ab40eedf4bfc35bc158e908f67eb2c3a5b85103. Recomputed from the file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-30 (merge): origin/main (SCRUM-435 forward proof #376, then SCRUM-446 #378 no-company DISBURSEMENT not-applicable) merged into the SCRUM-447 cheque-lineage branch; all renewal chains above and below are preserved and this entry is the merged postimage. No behaviour change beyond composing the two: `confirmDisbursement` keeps the SCRUM-447 tender/live-cheque refusals followed by the SCRUM-435 forward gate. Recomputed from the merged file with this test's own normalization.
// SCRUM-446 RENEWAL 2026-09-29: `resolveFinancierLeg` (DISBURSEMENT NOT_APPLICABLE only on proven evidence), the cancelled-sale guard on `moneySettled`, and the `confirmDisbursement` refusal wording; previous postimage bytes 243195, sha256 b42c6e1801d6af32ff2b66f67d46a71f30264f3b9fc7b19cbb17f36412e4e580. Recomputed from the file with this test's own normalization.
// SCRUM-446 RENEWAL 2026-09-30: `resolveFinancierLeg` takes the deal mode (`dealModeOf`) and returns NONE only for INTERNAL_INSTALLMENT (OR-1/OR-2, SCRUM-486 c21360); MANUAL_FINANCE_COMPANY, LEASE, CASH and mode-less deals stay UNKNOWN. Merged with origin/main (SCRUM-435 forward proof) so the pin below covers both. Recomputed from the merged file with this test's own normalization.
// SCRUM-446 /simplify 2026-09-30: `loadDealRoute` shared by the cockpit and the confirmDisbursement guard; previous postimage bytes 251598, sha256 068aa9d4b4090407fbef8d68bd6703a1b79af70ca3a71ebdd2ac2e416de00ee9.
// SCRUM-495 RENEWAL 2026-09-30: retired deal modes. `createFromQuote` and `finalizeDeal` call `assertOperatedDealMode` (convex/utils/dealModes.ts) and refuse LEASE / INTERNAL_INSTALLMENT with one shared message; `getClosingReadiness` is unchanged (the new DEAL_MODE_RETIRED check lives in the shared evaluator). Purely additive refusals before any write (an import and 2 call sites); no permission, schema, index, posting or idempotency change. previous postimage bytes 251934, sha256 ad2b302db906f1606703c16b24194e57275a3f918df4cfab1c223d00fde7f0f3. Recomputed from the file with this test's own normalization.
// SCRUM-495 /simplify 2026-09-30: `finalizeDeal` computes the mode once (`app.quoteModeAtSubmission ?? dealModeOf`) and `createFromQuote` refuses a retired quote before the customer fetch; the refusal is now a structured `DEAL_MODE_RETIRED` AppError (same message); previous postimage bytes 252782, sha256 361893addb014ea8aa1b1bba4898250cbbf9f7efe8397d2b563407cfc7cae234. Recomputed from the file with this test's own normalization.
// SCRUM-27 RENEWAL 2026-09-30: manual finance company settlement (backend). finalizeDeal freezes the letter-derived contribution and passes the manual payer identity; confirmDisbursement/cancelApplication/resolveFinancierLeg/ensureFinanceCompanyReceivable/proveFinanceReceiptAuthority recognise the manual payer (manualPayerOf) and refuse a manual deal not on plan v2; supplier-disbursement payer name prefers the letter name (bytes 255218, sha256 3bd3c28f26822ea9b1d7a6f8d56b2131d4f83522896d80586cac2f2d2081f3ce); earlier postimage bytes 251934, sha256 ad2b302db906f1606703c16b24194e57275a3f918df4cfab1c223d00fde7f0f3. Recomputed from the file with this test's own normalization.
// SCRUM-27 OR-12 RENEWAL 2026-09-30: `assertDealerEconomicsReady applies the appraisal-gap gate to a manual deal too (it has no quotation, so the early return skipped it); previous postimage bytes 255496, sha256 7c85d4faac1a617dd408eceb2330aba29cf02d984377515138feca40cc6fa977. Recomputed from the file with this test's own normalization.
// SCRUM-27 OR-12 /simplify 2026-09-30: comment/docblock wording only in `assertDealerEconomicsReady`; previous postimage bytes 255831, sha256 a2a8fb932401b5c11c4389a8f3132af3f0fce904431f536f0de7bdc554d8f31e.
// SCRUM-27 R1 RENEWAL 2026-09-30: manual deals gate handover/finalize on the whole letter unit (assertManualLetterReady, keyed on isManualFinanceApplication), refuse a stored gap-to-financier split, and every payer reader shows the letter name once entered (manualPayerLabel); previous postimage bytes 255846, sha256 7ea672416ea387ade9e402a5bc0a2f1ef7b6c7956904b4cdc1969668a2335eea. Recomputed from the file with this test's own normalization.
// SCRUM-27 R1 /simplify RENEWAL 2026-09-30: behaviour-preserving - assertManualLetterReady uses isManualLetterUnitIntact, manualPayerLabel moved to utils/manualFinancePayer.ts and computed once per row in `list`; previous postimage bytes 257647, sha256 e317d47828ff4068df552548008952939016411a123bf8ec655be26557a6baec. Recomputed from the file with this test's own normalization.
// SCRUM-447 RENEWAL 2026-09-30 (merge fix): `dealCockpit` gates the cheque/disbursement workflow flags (`chequeFaceUnrecorded`, `unattestedChequeId`, `chequeNeedsCorrection`, `expectedPaymentReRegistrable`) on the resolved financier leg (`settlementFacts.financierLeg !== "NONE"`), so a closed no-company deal is not pointed at registering/attesting a disbursement the server refuses; `expectedPaymentCorrectable` is unchanged; configured-company behaviour is unchanged (12 insertions, 3 deletions, cockpit projection only; no mutation, posting or permission change). Previous postimage bytes 269955, sha256 912cd1702a122046cb2235971796d1693cd533961d3c2897c121f00792cefd22. Recomputed from the file with this test's own normalization.
// SCRUM-27 RENEWAL 2026-09-30 (merge): origin/main (SCRUM-447 #375 cheque lineage, SCRUM-435, SCRUM-446) merged into the SCRUM-27 manual-financier branch; all renewal chains above are preserved and this entry is the merged postimage. No behaviour change beyond composing the two; previous SCRUM-27 postimage bytes 257129, sha256 9dc7f2ecdd1927ad0b27d1a9fcad8f316cca20715366077c3ad8ed05c741db7b; main's postimage bytes 270601, sha256 8815826a835f4e84b20fc817fd5ca9f05ae4bfa78bb78d7050281910683c3e0d. Recomputed from the merged file with this test's own normalization.
// SCRUM-495 RENEWAL 2026-09-30 (merge): origin/main (SCRUM-27 manual finance company, #385) merged into the retired-deal-modes branch; the SCRUM-495 and SCRUM-27 renewal chains above are both preserved and this entry is the merged postimage. No behaviour change beyond composing the two. Previous postimage (origin/main SCRUM-27) bytes 275796, sha256 76885ab6adcfabcadc11b1a870541fbd6d9e143ad7135fe3eeab18f8febc8c6e. Recomputed from the merged file with this test's own normalization.
// SCRUM-390 RENEWAL 2026-09-30: `finalizeDeal` passes `commissionBase` (G = plan v2 `financeCompanyReceivableMinor`, C = `forwardContributionMinor`, plan currency) to `completeSale`, plan v2 only, for the OR-5 commissionable vehicle margin (11 insertions); no permission, index, posting or idempotency change. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 276129, sha256 f664a291b96a3a14a8b07167138bf94cdcc13d40b1fa5b604a60ec69a5f05fcd. Recomputed from the file with this test's own normalization.
// SCRUM-239 RENEWAL 2026-09-30: app-owned return of a cleared finance-company disbursement cheque. New mutation `returnFinanceDisbursementCheque` (CONFIRM_FINANCE_DISBURSEMENT + VIEW_FINANCE, runWithIdempotency economic:true, every refusal before the first write, no forward-exception precondition; reverses the version's allocations, voids the payment, reverses/cancels/defers that version's own FINANCE_CASH_RECEIVED, marks the cheque RETURNED, audit-logged); `confirmDisbursement` now derives its payment key and cash-received identity from `financeDisbursementKeys` at the application's `disbursementVersion` (version 1 byte-identical to the historical keys) and stamps the version on the cleared cheque. NOT yet reviewed by an independent seat at the time of this renewal; read the hunks. Previous postimage bytes 276686, sha256 5ad2920f26cac906c1ecfcc79831433ab815e4bab334c730bfdd453614189ec5. Recomputed from the file with this test's own normalization.
// SCRUM-239 RENEWAL 2026-09-30 (2): coded, translated reason refusals (FINANCE_RETURN_REASON_REQUIRED / _TOO_LONG with `max`), the manager notification carries the display amount (`cheque.amount`, not minor units), and `dealCockpit` gains `disbursementReturn { mayReturn, chequeId, lastReturnedChequeId }` (server-computed gate for the cockpit action; read-only). Previous postimage bytes 286857, sha256 a5a0d621c22727051bd7ea287c0258205930c017f16c70a9592f712a389ae3c6. Recomputed from the file with this test's own normalization.
// SCRUM-239 /simplify 2026-09-30: behaviour-preserving - `returnFinanceDisbursementCheque` computes the payment currency once, and `FC_RETURN_REASON_MAX_LENGTH` moved to utils/fcCheque.ts (shared with the dialog); previous postimage bytes 288109, sha256 63ddd97092a5d28adbc60728c222fc695d9ba9edb6295904d4a0b61c25dce050. Recomputed from the file with this test's own normalization.
// SCRUM-239 RENEWAL 2026-09-30 (3): `returnFinanceDisbursementCheque` raises coded FINANCE_RETURN_NOT_FOUND (deal or cheque missing / foreign org) and FINANCE_RETURN_KEY_CONFLICT (contradictory key replay, via the optional `onFingerprintConflict` override of runWithIdempotency); no write before either refusal. Previous postimage bytes 288048, sha256 46b57cf12efad386e4424c722bddc8cf854550c8aaf1282a2813789c10691f51. Recomputed from the file with this test's own normalization.
// SCRUM-239 round-2 RENEWAL 2026-09-30: `confirmDisbursement` binds its idempotency fingerprint to the disbursement version (byte-identical at version 1; `disbursementVersion` added above 1) and refuses a stale key with coded FINANCE_CONFIRM_STALE_REQUEST via `onFingerprintConflict`; `returnFinanceDisbursementCheque` refuses a blank or over-long key with coded FINANCE_RETURN_KEY_INVALID before any read. Previous postimage bytes 288344, sha256 ab09b8642fb1158f32c4d342bca02f9bffe865074b3ba21a604dce3c2a0db15b. Recomputed from the file with this test's own normalization.
// SCRUM-239 round-3 RENEWAL 2026-09-30: `confirmDisbursement` takes `expectedDisbursementVersion` and refuses a mismatch (or an omitted version above 1) with coded FINANCE_CONFIRM_STALE_REQUEST before the idempotency probe and before any write; its already-confirmed and cheque refusals are coded (FINANCE_CONFIRM_ALREADY_CONFIRMED, FINANCE_CONFIRM_CHEQUE_*). Previous postimage bytes 289851, sha256 ebe97552d6830d5ba949638c4bf97234ed7743453a63714b34598e08d88521bc. Recomputed from the file with this test's own normalization.
// SCRUM-528 RENEWAL 2026-10-01: inalizeDeal refuses (coded QUOTE_ECONOMICS_DRIFTED) before the documents check and before any write when the quote's economics no longer agree with the pricing frozen on the application, or when a financed deal has no frozen snapshot (an import and 1 call site; logic in convex/utils/quoteEconomicsAnchor.ts); no permission, schema, index, posting or idempotency change. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 290260, sha256 aad5d6ac5aeb134e1ceeb74ebf19d898e885b979a94a5296d3b44158883c43bf. Recomputed from the file with this test's own normalization.
// SCRUM-528 /simplify 2026-10-01: behaviour-preserving - quoteMode declaration hoisted above the anchor call and passed to it (single computation); previous postimage bytes 290608, sha256 5a48dab206df99a5ef8e92bcc3a186addb8aa012e22d4bfedc7b0524380d7a7f. Recomputed from the file with this test's own normalization.
// SCRUM-69 RENEWAL 2026-10-01: finalizeDeal passes the FINANCE_FINALIZATION door to completeSale (1 call-site change); previous postimage bytes 290578, sha256 0f849708e6b8e17b758ef951aa00bb52607e64e42d2718b635486929edb53911. Recomputed from the file with this test's own normalization.
// SCRUM-555 RENEWAL 2026-10-02: convex-lint cleanup lane (owner ruling (B), Jira c21603-c21605) - five legacy .filter(q.field) reads become index reads + in-memory filters (getActiveReceivableAllocations ACTIVE filter; createFromQuote duplicate check via by_org_quote, in-flight check via by_org_vehicle scoped to the org, guarantors isDeleted !== true, valuation by_vehicle + find(companyId)). Behaviour-preserving read rewrite; no permission, posting, idempotency or write-path change. Reviewed at 48cd9e17d by Opus 5.5 (APPROVE WITH DOCUMENTED LOW RISK) and Codex gpt-6-sol xhigh (555B-01 dispositioned LOW -> SCRUM-557), Jira c21616. Previous postimage bytes 290715, sha256 2e3bf3d24262c8bafc7d0b78d660d902b7b0e1437094012d208e8c191f32cb50. Recomputed from the file with this test's own normalization.
// SCRUM-557 RENEWAL 2026-10-02: `createFromQuote` reads the vehicle valuation by exact (org, vehicle, company) through the new index `vehicleValuations.by_org_vehicle_company` (a cross-org row is never selected); no permission, posting, idempotency or refusal change; previous postimage bytes 290899, sha256 2dfd9254f526ec411f35ddc1db0963ae2630223522325e916e90ee6f2cf5fe1a. Recomputed from the file with this test's own normalization.
// SCRUM-567 RENEWAL 2026-10-02: financier-less CASH applications - finalizeDeal writes settlementStatus NOT_APPLICABLE on proven financier-less deals (shared isProvablyFinancierless predicate); resolveFinancierLeg returns NONE for a CLOSED, company-less, reciprocally-linked COMPLETED CASH sale; confirmDisbursement refuses with coded FINANCE_CONFIRM_NO_FINANCIER_PAYS / FINANCE_CONFIRM_NO_FINANCE_COMPANY; resolveSettlement holds moneySettled open until the sale's canonical customer invoice is proven paid when the financier leg is NONE (AF-567-1). No permission, index, posting or idempotency change. Reviewed at 4e42f5f52 by Opus 5.5 (APPROVE WITH DOCUMENTED LOW RISK) and Codex gpt-6-sol xhigh (AF-567-1 HIGH, fixed at e9a26c190; re-review pending), Jira c21710/c21711. Previous postimage bytes 291069, sha256 04bc4f66d306b4c9364b73277e6c2bec8fb336dc67b483e17255da422ed728ea. Recomputed from the file with this test's own normalization.
// SCRUM-420 RENEWAL 2026-10-03: comment-only - the finalizeDeal docblock names the new FINANCING_RECONCILED readiness check (3 insertions, 1 deletion, all comment lines); the refusal itself lives in the shared evaluator convex/utils/financedSaleRecognition.ts. No code, permission, schema, index, posting or idempotency change. Reviewed with the SCRUM-420 diff by Opus 5.5 (APPROVE) and Codex gpt-6-sol (APPROVE at 5ef9e4eb9). Previous postimage bytes 294188, sha256 d778b3593a20c38f2239f16ffd0e05d2a1efad9c1fd62bcd8bf1bfe13e415235. Recomputed from the file with this test's own normalization.
// SCRUM-571 S1 RENEWAL 2026-10-03 (draft-exit T2 guard + merge of main 2d04db43f); previous postimage bytes 294304, sha256 9941acf6f5d1388d6ebc4e4a7776113a3ccdc3637d3be6313b5f0b9a4719bb40. Recomputed from the file with this test's own normalization.
// SCRUM-599 RENEWAL 2026-10-04: `confirmDisbursement` derives `disbursementMethod` once, ABOVE `hookFinanceCashReceived`, and passes it as the new required `paymentMethod`, so a CASH receipt from a finance company debits cash on hand 1100 instead of bank 1110; the same variable still feeds `createCanonicalPayment`. Two comments name the receiving account. No permission, schema, index, refusal or idempotency change. Pinned postimage is ea1fad92b. Reviewed at 22ceb6482 by Codex gpt-6-sol (APPROVE) and Opus 5.5 (REQUEST CHANGES: R1-R4, R1 = this pin; all closed at ea1fad92b, Jira c21861); renewed under the owner's 2026-10-04 standing instruction to fix the defects the QA wave found — pending the owner's explicit ratification in Jira. Previous postimage bytes 294304, sha256 9941acf6f5d1388d6ebc4e4a7776113a3ccdc3637d3be6313b5f0b9a4719bb40. Recomputed from the file with this test's own normalization.
// SCRUM-603 RENEWAL 2026-10-04: the `list` query pages applications newest first - `.order("desc")` on both its index reads (by_org_status, by_org) plus a 2-line comment (4 insertions); read-only query, no mutation, permission, schema, index, posting or idempotency change. Reviewed with the SCRUM-603 diff (PR #431) by Codex gpt-6-sol. Previous postimage (after SCRUM-599) bytes 294559, sha256 1a982e13cfa8841de2f4da56a4a6a8b2c7d2b44df654bc93ef9b6eae9a1e3836. Recomputed from the file with this test's own normalization.
// SCRUM-571 S1 RENEWAL 2026-10-04 (merge of origin/main): combines SCRUM-599, SCRUM-603 and SCRUM-571 only, no new logic; previous postimage bytes 294755, sha256 917fa5a916084a51b4c0854552244f14169da09908d87bab8faa32a1a493a0c3 (main) and bytes 294570, sha256 4de2646d1eb7dcfe552f0f230f6f72ebbdaca97286b02ae37a363a73ea1aa237 (SCRUM-571 side). Recomputed from the merged file with this test's own normalization.
// SCRUM-629 wave 2B RENEWAL 2026-10-04 (owner-proxy ruling c21924): two display-read changes in the `dealCockpit` query (and its `buildCockpitMoney` helper), no mutation, permission, schema, index, posting or idempotency change. F-07: `documentRulesApply` is `requiredDocs.length > 0` so DELIVERY_ACTIONS reads NOT_APPLICABLE on a deal that needs no document; F-23: the CUSTOMER party's `reference` passes through `displayableDepositReference`, so the machine key `Deposit <id>` (which deposits.ts matches on) is never shown as a receipt reference. Previous postimage bytes 295021, sha256 b0755122f3ffa868e2413268497fb579ce060855b11f39e8e2816e3ee52000ca. Recomputed from the file with this test's own normalization.
// SCRUM-413 PR-B RENEWAL 2026-10-04: deal-door authority split (D-32) - `setSupplierSettlementRoute` requires manage:supplier_settlement; `cancelApplication` is status-sensitive (CLOSED needs cancel:closed_deal, other statuses create:finance_application); the `dealCockpit` `mayCancelFinalized` projection mirrors it. finalize:financed_deal no longer read. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 295120, sha256 eae8817316a377e714f4d78d72f988458fe22ad4edf6549e69848ee19912b04b. Recomputed from the file with this test's own normalization.
// SCRUM-413 PR-B RENEWAL 2026-10-04 (2), /simplify cleanup: `cancelAuthorityFor` (convex/utils/permissions.ts) is now the single source of the cancel authority tiers, used by `cancelApplication` and `mayCancelFinalized`; the CLOSED check in `cancelApplication` is an in-memory check on the role the entry gate loaded, refusing with the same FORBIDDEN message as requireTenantAuth; a stale comment removed. Same refusal codes, messages and precedence. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 296557, sha256 7ca78cfd1cc9b769431481cbc22606e996c54da4c8f038a93ebf634f9b669d7f. Recomputed from the file with this test's own normalization.
// SCRUM-413 PR-B RENEWAL 2026-10-04 (3), D-37 (Codex F-01): `dealCockpit`'s `mayCancelFinalized` gains one conjunct for a CLOSED v2 deal, `forwardCancelRefusal(forwardProof) === null`, reusing the proof already derived (no extra read); its docblock is reworded. Cockpit projection only: no mutation, permission, schema, index, posting or idempotency change. The fail-closed branch lives in convex/utils/financeCompanyForward.ts. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 296546, sha256 297d44fd7458b015f0c9d1a21669c8c3bc3565f9207072dbb9465094b82759fb. Recomputed from the file with this test's own normalization.
// SCRUM-413 PR-B RENEWAL (4): the two cancel forward refusals in cancelApplication now throw a coded AppError (throwAppError(forwardBlock.code, forwardBlock.message)); nothing else in this file changed.
// SCRUM-413 PR-B RENEWAL (5), /simplify cleanup: `dealCockpit` names its cancel inputs (`planVersion` hoisted, `cancelPermitted`, `cancelForwardOk`) and returns `cancelPermitted && cancelForwardOk` for `mayCancelFinalized`; docblock trimmed. Same value for every input; no mutation, permission, schema or posting change. NOT yet reviewed by an independent seat; read the hunks. Previous postimage bytes 297003, sha256 afe08de3d3a38ea0ca7bb236b1217a86484832a4fc4f61bd958ff8cb28d2440c. Recomputed from the file with this test's own normalization.
// SCRUM-641 RENEWAL 2026-10-04 (updateStatus requireCommercialVehicle): `updateStatus` APPROVED refuses a soft-deleted vehicle (VEHICLE_DELETED), and a missing or foreign one (VEHICLE_NOT_FOUND), before any write, via the shared `requireCommercialVehicle` (convex/utils/vehicleLiveness.ts): an import, one vehicle read and one call; no permission, schema, index, posting or idempotency change, rejection/cancellation paths untouched. Previous postimage bytes 295120, sha256 eae8817316a377e714f4d78d72f988458fe22ad4edf6549e69848ee19912b04b. Recomputed from the file with this test's own normalization.
// SCRUM-641 RENEWAL 2026-10-04 (2): `createFromQuote` keeps the quote line's already-loaded vehicle documents and hands them to `assertAcquirable`/`acquireVehicle` (no added read); previous postimage bytes 295369, sha256 338391684e89abb93f07e5ab3a1417c4130914987a72cc4748f3c792cb71c7ca.
// SCRUM-641 RENEWAL 2026-10-04 (merge of origin/main 29e2bfd87): combines SCRUM-413 PR-B and SCRUM-641 only, no new logic; previous postimage bytes 296664, sha256 74cc619fd83c3b1a365f18203dc7e6af325dd7782bf280e87c7d66a21d24f1bd (main) and bytes 295593, sha256 5b81ad968622a8593178d8d14c261f466a89f41e52acbb6500223c362434a5ae (SCRUM-641 side). Recomputed from the merged file with this test's own normalization.
// SCRUM-690 F-PNTR-1 RENEWAL 2026-10-05: `summarizeCockpitExpenses` reads the execution-fee position (`executionFeePosition`) — an unrecorded fee keeps expenses unreconciled and the headline gets `executionFee`; `buildCockpitMoney` passes it to `deriveManagementProfit`. No permission, posting, idempotency or mutation change; previous postimage bytes 297137, sha256 329ef90b22af01266ab0c272554f0ebfb2e0fc30c8734225053861abdd0cec6d. Recomputed from the file with this test's own normalization.
// SCRUM-693 RENEWAL 2026-10-05 (Sol 6 owner-proxy ruling AUTHORIZE, recorded in Jira SCRUM-693): the CLOSED-deal cancel teardown is extracted verbatim into the exported `cancelClosedApplicationTeardown` (and the close-out into its exported helper) so convex/dealUnwind.ts finishes an unwind through the same code; `assertNoActiveDealUnwind` refuses cancel, expected-payment registration/correction, disbursement confirmation and cheque return while an unwind is ACTIVE; a CLOSED, paid v2 deal's cancel refuses with the coded DEAL_CANCEL_USE_UNWIND before the forward refusal (v1 and unpaid v2 unchanged). Sol compared the extracted teardown line by line (same order and operands). Condition: fresh independent exact-SHA certification of the frozen PR #466 head before merge. Previous postimage bytes 297137, sha256 329ef90b22af01266ab0c272554f0ebfb2e0fc30c8734225053861abdd0cec6d. Recomputed from the file with this test's own normalization.
// SCRUM-693 RENEWAL 2026-10-05 (2), ruling B F2 (Jira c22129; pin renewal authorized by Sol 6, recorded in Jira SCRUM-693): a CLOSED, paid v2 deal's cancel points at the unwind (DEAL_CANCEL_USE_UNWIND) only when the shared `paidDealReversalRoute` (convex/utils/dealUnwindGuard.ts) says UNWIND; a cheque deal or one whose receipt records disagree keeps the manual-correction refusal it had before. One import and one conjunct; still a refusal before any write; no permission, schema, index, posting or idempotency change. Previous postimage bytes 298607, sha256 d20d5860159609de5ce9645a9fc2fd76f82dcacd13d9c446300a4b3272d5ec32. Recomputed from the file with this test's own normalization.
// MERGE 2026-10-05 (PR #466 resynced onto main b6f64fe24): the union of the SCRUM-690 renewal above and the two SCRUM-693 renewals; no other change. Byte-additive proof: 297137 + 620 (SCRUM-690) + 1685 (SCRUM-693) = 299442. Previous postimages 297757 / 2ccb8ecae58098d05573585b6e7b722487961c93f718c9e83a88b622c50e4d9b (main) and 298822 / 65171fad9a7fe45531dff5ec1936a4ef6a5809abc495dd7cad4bcbc7c3038ebc (PR #466). Recomputed from the file with this test's own normalization.
// SCRUM-394 RENEWAL 2026-10-06: `repairQuoteEconomicsLineage` advances `economicsRevision` when it writes `customerFirstPaymentMinor` (one patch field plus a 3-line comment; byte-additive 299442 + 365 = 299807). No permission, schema, index, posting or idempotency change. Pin renewal authorization requested from Sol 6 via the orchestrator (AF-101); recorded in Jira SCRUM-394. Previous postimage bytes 299442, sha256 c7609871a759a1c149c3d6c9dd4cf570ee012e7f3cb74da6f221a74b0488ebe5. Recomputed from the file with this test's own normalization.
// SCRUM-571 S2a RENEWAL 2026-10-06 (Sol 6 owner-proxy ruling AUTHORIZE, recorded in Jira SCRUM-571 and DECISIONS.md D-55): D-43 judges the canonical customer invoice on every financier leg; a cancelled sale reads NONE, and a linked non-COMPLETED sale reads UNKNOWN without reading its invoice (S2-C1). D-48 projects the same invoice position into the financed cockpit. In applications.ts this changes only resolveSettlement, resolveCustomerPosition, buildCockpitMoney.customerInvoice, dealCockpit.customerInvoiceState, and their import; no permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 299807, sha256 3b8ed2e9f81f0fbb4d70b4b3329bf5b1bc57f006ead15d86bd055826e75a9c63 (main, after SCRUM-394). Merge of origin/main 2013d5c2f (SCRUM-394 #479 combined with S2a; no new logic). Byte-additive proof: 299807 (main) + 2201 (S2a: 301643 - 299442) = 302008. Recomputed from the merged file with this test's own normalization. Fresh exact-SHA certification of the renewal head is required before merge.
// SCRUM-766 PR-A RENEWAL 2026-10-07 (owner rulings c22413, recorded in Jira SCRUM-766): the cockpit money block carries `shortfall: {method, totalMinor, valuationMinor, termsMinor}` read through the single server helper `shortfallState`, and the rail facts name the net shortfall; read-only projection, no permission, schema, index, posting or idempotency change in this file. NOT yet reviewed by an independent seat at the time of this renewal; read the hunks. Previous postimage bytes 302008, sha256 1bdf3cce896e18e3edb5631dffea2614adf5b1fb3c590a8bcc4805a669613f0f. Recomputed from the file with this test's own normalization.
// SCRUM-766 PR-A /simplify: one shortfallState call in the cockpit money block (302604 -> 302646, beaf9eea... superseded); no other change.
// SCRUM-803 RENEWAL 2026-10-08 (owner ruling c22491; owner "Approved" 2026-10-08, relayed verbatim by the orchestrator (AF-101) in Slack C0BSVS5NXNU and recorded in Jira SCRUM-803): `resolveSettlement` gains the `export` keyword (1 token, +7 bytes) so the sale-keyed `sales.dealCockpit` reuses the application cockpit's `moneySettled` verdict instead of forking it. No logic, permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 302646, sha256 11bda6a285ec49bc2224a8477c765002316b4714c40486ed58f72c195fcf2b3c. Recomputed from the file with this test's own normalization.
// SCRUM-766 PR-B RENEWAL 2026-10-14 (owner rulings SCRUM-766 Q2 and Batch 2 Q-A, relayed by the requester from a fresh Jira read; this session cannot read Jira): `finalizeDeal` freezes the commissionable-margin contribution from `financedSalePlan.commissionContributionMinor` (the contribution BEFORE the customer's direct payment to the finance company) instead of `forwardContributionMinor`, so the commission is the same wherever the customer's money goes. One token on one line (+3 bytes); no permission, schema, index, posting or idempotency change in this file; the amount the sale forwards (`forwardContributionMinor`) is untouched. Previous postimage bytes 302653, sha256 39a91a39bf3998b4aa9de1a8560cd26cd931d1df6d34a8dc97cbefb894899bf3. Recomputed from the file with this test's own normalization.
// SCRUM-411 RENEWAL 2026-10-14 (plan v3, server-derived sale economics; pin renewal NOT yet authorized by Sol 6 or reviewed by an independent seat; read the hunks): `finalizeDeal` dates a v3 sale at the evidenced vehicle handover (`financedSaleRecognitionDate(app, now, plan version)`), freezes `considerationMinor` (v3) beside the v1/v2 invoice field, and treats plan v2 and v3 alike as forward plans for `financedSalePlanVersion`, the frozen dealer contribution and the commission base; `cancelApplication`, `confirmDisbursement` and the cockpit use the shared `isForwardPlanVersion`. No permission, schema-index or idempotency change in this file; v1/v2 behavior unchanged. Previous postimage bytes 302653, sha256 39a91a39bf3998b4aa9de1a8560cd26cd931d1df6d34a8dc97cbefb894899bf3. Recomputed from the file with this test's own normalization.
// SCRUM-411 RENEWAL 2026-10-14 (2) (Opus /simplify REVISE; pin renewal NOT yet authorized by Sol 6 or re-reviewed by an independent seat; read the hunks): the four forward-plan checks in `finalizeDeal` read the plan through the shared `isForwardPlan` type guard instead of repeating `version === 2 || version === 3`; the direct-route commission base is the plan's `grossDealerSettlementMinor` (the finance company's receivable is 0 on that route, so it was a zero base); one stale comment corrected. No permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 303319, sha256 2fb396682bc809b0fd2dff404652dcdaa9822516985d2fb8adf38f9b7c139ea4. Recomputed from the file with this test's own normalization.
// SCRUM-411 RENEWAL 2026-10-14 (3) (SCRUM-407 c21031 / SCRUM-411 P2-01..P2-03; pin renewal NOT yet authorized by Sol 6 or reviewed by an independent seat; no Sol 6 certification is claimed; read the hunks): (a) `finalizeDeal` refuses a forward plan until the current frozen forward due (H + D) is SETTLED on the books for the current plan fingerprint (`forwardFinalizeRefusal` / `prospectiveForwardPlan`), so the payment precedes the sale; (b) `confirmSupplierDisbursement` requires the same forward proof before the direct finance-company transfer; (c) a held deposit that was refunded or forfeited while the agreed first payment is still owed is refused rather than treated as paid; (d) the direct route accepts a held deposit and forwards it with the contribution. DISCLOSURE: the manager-only rule for cancelling a CLOSED financed deal in `cancelApplication` now extends to plan v3 as well as v2 (the shared `isForwardPlanVersion`), and a CLOSED forward deal cannot be cancelled while its forward payment is on the books. No permission-table, schema-index or idempotency-key change in this file; v1 behavior unchanged. Previous postimage bytes 303453, sha256 1c613595f985b83120f5eedf09883a6e2e1940ea2b42cd532d437887c312103c. Follow-up in the same renewal (Opus /simplify, pilot-relevant corrections; still not Sol 6 certified): the finalize forward gate now throws the coded `throwAppError(forwardRefusal.code, forwardRefusal.message)` (message text unchanged, localized EN/AR), `confirmDisbursement` and `confirmSupplierDisbursement` share `assertForwardSettledForTransfer`, and `prospectiveForwardPlan` narrows with an explicit `plan.version === 3`. Previous postimage bytes 303574, sha256 31d821f5fbc7d184501ccb3d27d0eed0d3d51ca09a13ab2522b6ddebd3b82b3a. New postimage bytes 303425 (-149 over that postimage), sha256 27f6d41a26bcbfc8af21b42095c1cdb5a7531fc3dff4d1408a70ebeda3a3ab4d, as computed by the owner's workspace tool from the file with this test's own normalization (CRLF to LF, SHA-256). The negative control is unchanged.
// SCRUM-411 MERGE 2026-10-14 (origin/main 5e35084f9, SCRUM-766 PR-B #582): the SCRUM-766 PR-B and SCRUM-411 renewal chains above are both preserved and this entry is the merged postimage. The one composed hunk: `finalizeDeal` freezes `commissionBase` as {approvedMinor: `grossDealerSettlementMinor` (SCRUM-411; the direct route zeroes the receivable), contributionMinor: `commissionContributionMinor` (SCRUM-766 PR-B, before the customer's direct payment)}. No permission, schema, index, posting or idempotency change in this file. Previous postimages 302656 / 6b299b91af057ca7613d3ed134f09c27716b5d2825832d7e83b0d2cf776e6dd9 (main) and 303425 / 27f6d41a26bcbfc8af21b42095c1cdb5a7531fc3dff4d1408a70ebeda3a3ab4d (SCRUM-411). Recomputed from the merged file with this test's own normalization. The merged postimage (303535 / 99f98df62142b05697d6b619d6a550b9a7667be83422c768ceeca1c2e864d63c) was reviewed by Opus and by an independent Codex seat.
// SCRUM-411 direct-route follow-up 2026-10-15 (Codex findings on the merge; Opus reviewed these changes): (a) `confirmSupplierDisbursement` loads the linked sale once before the status gate and accepts a CANCELLED application only when its finalized sale is a same-org CANCELLED sale (a late advice is evidence of a payment already made; an application cancelled before finalize is still refused), and skips the live-sale forward-settlement proof for a cancelled sale only; (b) the cockpit fact `forward.transferConfirmed` is also true once a supplier advice is on file (`supplierDisbursementConfirmedAt` or `supplierDisbursedAmountMinor`, the predicate `reverseFinanceCompanyForward` refuses on), so the direct route no longer offers to void the showroom's payment (the server refusal is in `convex/financeCompanyForward.ts`). No permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 303535, sha256 99f98df62142b05697d6b619d6a550b9a7667be83422c768ceeca1c2e864d63c. New postimage bytes 304117, sha256 91e51f802c57004f0bc5bddb9b591bbf3790164736d152b110678fec46651cb6, computed independently by the owner's workspace tool from the file with this test's own normalization (CRLF to LF, UTF-8): bareCR=false, conflict markers=false.
// SCRUM-411 direct-route follow-up 2026-10-15 (2) (Codex P2; Opus reviewed): a late supplier advice on a CANCELLED sale no longer resets `settlementStatus` to EXPECTED, so the NOT_READY that `cancelApplication` set is preserved (a live sale still moves to EXPECTED); the supplier evidence fields are written either way. No permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 304117, sha256 91e51f802c57004f0bc5bddb9b591bbf3790164736d152b110678fec46651cb6. New postimage bytes 304488, sha256 3c6e8dad75e0a9df486fd553bbeb4795d9c1e013d1d48155703c1d2cd426eec5, computed independently by the owner's workspace tool from the file with this test's own normalization (CRLF to LF, UTF-8): bareCR=false, conflict markers=false.
// SCRUM-411 2026-10-15 renewal (CodeRabbit 4276958526; owner-authorized; Opus /simplify accepted, Codex confirmed 101 normalized bytes): `loadDealRoute` passes `recordedConsideration: recordedFinancedConsideration(sale)` to the read-only `saleIsAgentSale` classifier, with its import, so the cockpit reads a consigned through-dealership v3 entitlement against the sale's persisted consideration K like `saleEconomics` does. No permission, schema, index, posting or idempotency change in this file. Previous postimage bytes 304488, sha256 3c6e8dad75e0a9df486fd553bbeb4795d9c1e013d1d48155703c1d2cd426eec5. New postimage bytes 304589, sha256 a0db37c539e2e029aa5b1efa065ff0cabe1c6657fd19132af3c455b1511fb3ec, recomputed independently by Codex from the file using this test's normalization (CRLF to LF, UTF-8): bareCR=false.
// SCRUM-54 RENEWAL 2026-10-16 (finance-company receipt names its physical bank; pin renewal NOT yet authorized by Sol 6 or reviewed by an independent seat; read the hunks): `confirmDisbursement` gains optional `bankAccountId`, validated active/same-org/same-currency via `requireActiveBankInCurrency` AFTER `proveFinanceReceiptAuthority` and BEFORE any write (CASH refuses a bank), carried into the FINANCE_CASH_RECEIVED hook and, only when named, into the idempotency fingerprint; new read-only query `listDisbursementBankOptions` (CONFIRM_FINANCE_DISBURSEMENT, fails closed past 100 active banks). No schema, index or posting-rule change in this file. Previous postimage bytes 304589, sha256 a0db37c539e2e029aa5b1efa065ff0cabe1c6657fd19132af3c455b1511fb3ec. New postimage bytes 308045, sha256 11539d48ccb1aa8d197b236a59cd74193aebf064f54fe3607fd218b3672cfda5. Recomputed from the file with this test's own normalization. Fresh exact-SHA review of the renewal head is required before merge.
// SCRUM-54 RENEWAL 2 2026-10-16 (Opus /simplify REVISE, then Codex TEN-1 finding; the owner has standing approval to proceed with review, but exact-head independent Opus/Codex certification is still PENDING and Sol 6 has NOT certified this renewal), two hunks: (a) the indexed `by_org_source` finance-application receivable lookup is extracted into one QueryCtx-compatible `findFinanceReceivable` used by BOTH `proveFinanceReceiptAuthority` (same refusal text and checks, unchanged) and `listDisbursementBankOptions`; the picker now returns an explicit fail-closed `receivableMissing: true` (needsBank true, no banks) instead of an empty list that read as "no eligible bank", and a CASH application exits before any receivable lookup. The finalized normal path is unchanged. (b) TEN-1: `listDisbursementBankOptions` and the fresh-operation body of `confirmDisbursement` load the application through `requireOwnedRow(ctx, orgId, "financeApplications", id, "Application not found.")` instead of a hand-written `db.get` plus org check; the refusal text is unchanged. The pre-replay `knownApp` read is deliberately kept manual so a historical bank-less key still replays and a foreign id leaks no version. `requireActiveBankInCurrency` (convex/utils/bankAccountGuards.ts) uses `requireOwnedRow` for the bank with its current not-found message. No order, schema, index, permission or posting change in either hunk. Previous postimage bytes 308045, sha256 11539d48ccb1aa8d197b236a59cd74193aebf064f54fe3607fd218b3672cfda5. New postimage bytes 308648, sha256 9c72e1a74f88aa63e3c48a4d7af3e0b08ad00727ad434a04df0ae1c3d192e6ad. Recomputed from the file with this test's own normalization.
// SCRUM-54 RENEWAL 3 2026-10-16 (CodeRabbit current-head review at f17baac, findings independently validated by Codex; exact-head Opus and Codex review is PENDING and Sol 6 has NOT certified this renewal): bank-picker query refactor. `listDisbursementBankOptions` no longer reads active banks and filters currency afterwards under its own 100-row constant; it calls the shared `listEligibleBanks` (convex/utils/bankAccountGuards.ts), which reads the new `by_org_active_currency` index for the receivable's currency and reports `truncated: true` with no banks only when more than 100 eligible banks exist, so banks in other currencies can no longer hide an eligible one. The CASH early exit and the `receivableMissing` state are unchanged, and `confirmDisbursement` still validates the chosen bank through `requireActiveBankInCurrency`. No permission, posting or idempotency change in this file. Previous postimage bytes 308648, sha256 9c72e1a74f88aa63e3c48a4d7af3e0b08ad00727ad434a04df0ae1c3d192e6ad. New postimage bytes 307998, sha256 a96c4c97df3189ff6b7bc22aa8817bff9180be271c0dd08ca082d3d38b43daf0, recomputed independently by Codex and by a read-only Opus review using this test's normalization (CRLF to LF, no bare CR), both matching these values; this session had no working shell and did not recompute it. Exact-head review remains pending.
// SCRUM-760 RENEWAL 2026-10-19 (pin renewal NOT yet authorized by Sol 6 or reviewed by an independent seat; read the hunk): `cancelApplication`'s already-CANCELLED branch returns without calling `releaseHoldForApplicationQuote`/`releaseRootsForApplicationQuote` when the application has a `finalizedSaleId`, so a repeated cancel of a reversed deal no longer drops the deposit hold the unwind or closed-deal teardown reinstated (SCRUM-712 pending decision). One guard, no permission, schema, index, posting or idempotency change. Previous postimage bytes 307998, sha256 a96c4c97df3189ff6b7bc22aa8817bff9180be271c0dd08ca082d3d38b43daf0. Recomputed with this test's own normalization.
// SCRUM-760 RENEWAL 2026-10-19 (2) (#632, Codex TEN-1; the owner authorized this renewal in their own words, "Authorize the applications.ts pin renewal on #632.", 2026-10-19T23:39:46Z; NOT authorized by Sol 6 and NOT yet independently reviewed at the time of this renewal; both seats review it before merge; read the hunk): `returnFinanceDisbursementCheque` loads the application and the cheque through `requireOwnedRow` instead of a hand-written `ctx.db.get` plus org compare, and maps its not-found error back to the coded `FINANCE_RETURN_NOT_FOUND` refusal, so the refusal, its translation and the SCRUM-239 suite are unchanged. No permission, schema, index, posting or idempotency change. Previous postimage bytes 308355, sha256 56f1da49572b6e9c40902ce3f428fe188956b1ad1d32cdb92abb30ebf48d1c2f. Recomputed from the file with this test's own normalization.
// SCRUM-801 RENEWAL 2026-10-21 (re-merge of #525 onto main 87c3a076+; the user authorized this pin renewal in their own words on 2026-10-21T12:27:19Z: "Authorize the applications.ts pin renewal on #525"; NOT authorized by Sol 6 and NOT yet independently reviewed; both seats review this exact head before merge; read the hunks): `finalizeDeal` refuses the deposit treatment OTHER at its start, after auth and ahead of every read, through `refuseDepositOtherTreatment` behind `DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED` (one import and one 9-line guarded refusal; no permission, schema, index, posting or idempotency change). Byte-additive proof: 308390 (main) + 634 = 309024. Previous postimage bytes 308390, sha256 425f02c0d609652efa56edb96f060678315d64a5fbc0781c1013659dd088b0cb. New postimage bytes 309024, sha256 f2738f5b183b211bbfbc9d28e245fe40130802ebc6582e4df8a88b5a7b4e7180. Recomputed from the file with this test's own normalization (CRLF to LF, UTF-8).
// SCRUM-766 PR-C RENEWAL 2026-10-28 (NOT authorized by the owner or Sol 6 and NOT yet independently reviewed; the coordinator must obtain the owner's pin-renewal authorization in their own words before merge; read the hunk): `setSupplierSettlementRoute`'s mirror of the direct-route entitlement check measures the approved amount against the supplier's EFFECTIVE entitlement (his contract entitlement less the supplier concession recorded on this application, via `effectiveSupplierEntitlementMinor`/`storedConcessionMinor`), so the route can be chosen after a concession is agreed (owner ruling SCRUM-760 c23812 ruling 3). One import and one argument expression; with no concession the value is identical to before. No permission, schema, index, posting or idempotency change. Previous postimage bytes 309024, sha256 f2738f5b183b211bbfbc9d28e245fe40130802ebc6582e4df8a88b5a7b4e7180. New postimage bytes 309439, sha256 96445f1aef6b9cf2a7fe819097af19a847628498e8d45628d2e799e54d3e446a. Recomputed from the file with this test's own normalization (CRLF to LF, UTF-8).
// SCRUM-760 RT11-DOORS RENEWAL 2026-10-28 (#702; owner ruling SCRUM-760 c23862 rulings 6 and 7; covered by the owner's standing grant "You have my full authorization on anything but deleting repo files"; NOT authorized by Sol 6; both seats review this exact head before merge; read the hunks): one import of `assertRt11DoorAllowed`/`isRt11DoorDisabled`; `correctExpectedPayment` refuses with the coded RT11 door once the supplier disbursement is confirmed or the deal is disbursed, and keeps the pre-pilot disbursement refusal if the switch is retired (ruling 6, before payout only); `dealCockpit.expectedPaymentCorrectable` mirrors that read; `amendSupplierDisbursementAdvice` loads the application through `requireOwnedRow` and then refuses through `SUPPLIER_ADVICE_AMENDMENT_PILOT_DISABLED` (ruling 7). No permission, schema, index, posting or idempotency change. Previous postimage bytes 309439, sha256 96445f1aef6b9cf2a7fe819097af19a847628498e8d45628d2e799e54d3e446a. New postimage bytes 310108, sha256 9c7cb795ffb4ee957606774ae6f68d69855ca07ce704bb0105b2d9d8aa1ce0bd. Recomputed from the file with this test's own normalization (CRLF to LF, UTF-8).
// SCRUM-886 RENEWAL 2026-11-01 (PR #746, hide vehicle cost fields from callers without view:cost_price; pin renewal NOT yet authorized by the owner or Sol 6 and NOT yet independently reviewed; the coordinator must obtain the owner's pin-renewal authorization in their own words before merge; read the hunks): two hunks in `get` only: one import of `projectOptionalVehicleForRole` from `./utils/vehicleCostVisibility`, and the returned `vehicle` becomes `projectOptionalVehicleForRole(vehicle, role)`, which strips cost fields for a role without view:cost_price. No permission-check, schema, index, posting or idempotency change; no mutation touched. Byte delta: 310108 + 125 = 310233 (2 insertions, 1 deletion). Previous postimage bytes 310108, sha256 9c7cb795ffb4ee957606774ae6f68d69855ca07ce704bb0105b2d9d8aa1ce0bd. Recomputed from the file with this test's own normalization.
// SCRUM-886 RENEWAL 2026-11-02 (PR #746 round 13; owner ruling SCRUM-886 c24358; pin renewal NOT yet authorized by the owner or Sol 6 and NOT yet independently reviewed; the coordinator must obtain the owner's pin-renewal authorization in their own words before merge; read the hunks): `finalizeDeal` refuses a SOURCED sale first when the actor cannot read vehicle cost, through `assertActorMayCompleteConsignedSale` behind the coded `CONSIGNED_SALE_NEEDS_COST_ACCESS` (one import and one guarded call, keyed on `sourceType` and the actor's permission only, before any cost read). No schema, index, posting or idempotency change. Byte delta: 310233 + 757 = 310990. Previous postimage bytes 310233, sha256 fd57fdb8101151f0226537b28f709595a9a76a89b2d07cd4e986266b2c0ad36d. Recomputed from the file with this test's own normalization.
// SCRUM-902 RENEWAL 2026-11-04 (stacked after PR #766; owner ruling SCRUM-902 c24475 "Yes, gate all"; covered by the owner's standing grant "You have my full authorization on anything but deleting repo files"; NOT authorized by Sol 6; both seats review this exact head before merge; read the hunks): `dealCockpit` only, the direct consequence of that ruling. Without view:cost_price the profit field becomes the reason CostAccessRequired and the SUPPLIER party `amountMinor` becomes null (the row and its position are kept). No schema, index, posting or idempotency change and no other function touched. Byte delta: 310990 + 885 = 311875. Previous postimage bytes 310990, sha256 a71be444808a78c22d32a1573f20ff37acd07b1a9a36d547292d35603fb4955f. Recomputed from the file with this test's own normalization.
// SCRUM-908 RENEWAL 2026-11-05 (PR #772 round 4; owner ruling SCRUM-902 c24475 "Yes, gate all" applied to the management net profit work; covered by the owner's standing grant "You have my full authorization on anything but deleting repo files"; NOT authorized by Sol 6; both seats review this exact head before merge; read the hunks): the existing `./utils/vehicleCostVisibility` import gains `canReadVehicleCost`, and `dealCockpit` is the only function changed. Without view:cost_price (`canReadVehicleCost`) the `money.profit` and `money.managementProfit` fields become the reason CostAccessRequired and supplier amounts are withheld, the same shape PR #766 uses. No schema, index, posting, permission-check or idempotency change and no other function touched. Previous postimage bytes 310990, sha256 a71be444808a78c22d32a1573f20ff37acd07b1a9a36d547292d35603fb4955f. Recomputed from the file with this test's own normalization.
// SCRUM-808 RENEWAL 2026-11-04 (PR #773, per-organization deal number; covered by the owner's standing grant, relayed by the pilot coordinator: "Don't stop working until the pilot is ready in production, You have my full authorization on anything but deleting repo files"; NOT authorized by Sol 6 and NOT yet independently reviewed; both seats review this exact head before merge; read the hunks): six added lines and no removed ones. One import of `allocateDealNumber`; `createFromQuote` allocates the organization's next deal number inside its own transaction (a comment, the allocation, and the `dealNumber` field on the insert); `dealCockpit` projects the stored `dealNumber` when present (a comment and one spread). No permission, schema, index, posting or idempotency change in this file. Allocating from a hidden financeApplications insert trigger instead would leave this file untouched but make financed numbering an invisible side effect while cash numbering stays explicit in insertSaleRecord. Byte-additive proof: 310990 (main 644d785d) + 439 = 311429 (sha256 5f58d735034d8d4085d5eb2f38ed73e39be3e627d83fa876c48ca3b77265dcca). MERGE 2026-11-05 with origin/main 88658d2a0 (SCRUM-908 #772 dealCockpit cost gate, postimage 311584 / b69e46e66d0de8ea87dda332646d5420e35d46a6853150365a92f408785314ac): both chains preserved, no hunk composed; byte-additive 311584 + 439 = 312023. New postimage bytes 312023, sha256 8104ae8d0fd1d5fc33e9ba4cd90dfcdfb2140ddc38d9bed5d50b99641a8705ca. Recomputed from the merged file with this test's own normalization (CRLF to LF, UTF-8): bareCR=false, conflict markers=false.
// MERGE 2026-11-05 - SCRUM-902 PR #766 with origin/main f5dc1424bf2a61c4b487704ec7e6738390486b16: both renewal chains preserved. dealCockpit gate hunk takes main canReadVehicleCost (same system-owner/cost-grant rule); supplier-withholding comment hunk takes ours. No hunk composed. Main transaction-local dealNumber allocation and projection preserved. New postimage bytes 312127, sha256 20a736a051a91a5bb00be90742b77950b43bff3292da181d27be4909d5bb4428. Recomputed from the merged file with this test's own normalization (CRLF to LF, UTF-8); bareCR=false, conflict markers=false. Implementer evidence, not independent certification.
// MERGE 2026-11-05 - SCRUM-858 PR #710 with origin/main 075eaff37306f84b9b0400829aa90ffba3351a3f: applications.ts takes main's complete postimage; no hunk composed. Branch postimage 310990 / a71be444808a78c22d32a1573f20ff37acd07b1a9a36d547292d35603fb4955f becomes 312127 / 20a736a051a91a5bb00be90742b77950b43bff3292da181d27be4909d5bb4428. Recomputed from the merged file with this test's normalization (CRLF to LF, UTF-8); bareCR=false. dealWorkspace.ts is unchanged at 10142 / 9b3110fb3e3d79b783c09acb18bd9c7b9fdc060edc0385b4561cc501324d4ce1. Implementer evidence, not independent certification.
// SCRUM-928 RENEWAL 2026-11-07: the owner's explicit "Match the deal page"
// implementation brief requires one shared server derivation. Read-only supplier
// evidence, fee summarization and cockpit profit composition move unchanged to
// utils/dealSettlementFigures.ts so the report can batch its inputs. Async loaders
// delegate to those pure functions; no mutation, permission, posting, validator,
// lifecycle decision or commission amount changes. The helper is pinned below
// as well, preserving change-control coverage of the moved decisions. Previous
// postimage 312127 / 20a736a051a91a5bb00be90742b77950b43bff3292da181d27be4909d5bb4428.
// Implementer source/serial-harness evidence only. Independent exact-head Opus
// and Codex certification remains required before merge; neither is claimed here.
// SCRUM-455 PR 828 renewal: createFromQuote binds the canonical deal in the same transaction.
// Previous postimage 295282 / f0eae1d0ae859f20fc6209a1ee3f9b1e6abbe38660ce35e5a7aebd984d31d091.
// Existing and legacy quotes are covered in dealNumber.scrum808.test.ts. Independent review is pending.
// SCRUM-635, 2026-11-19: the owner explicitly approved the exact
// applications.ts postimage in the SCRUM-635 packet. Handover verifies
// first-payment evidence before writing its timestamp. The existing
// permission and request shape stay in place. The owner separately
// approved this comment-only size correction. TypeScript matched the
// previously approved executable source. Previous main postimage 295320 /
// 7215047a594f60fd18dfce92646395aa77f1ae45c779cc2dcabf34172feb8d1d.
// This records owner approval only. Independent review is required.
// SCRUM-635 route review, 2026-11-19: the owner explicitly approved the
// exact revised file in the SCRUM-635 packet. Every new handover records
// evaluation so closing rechecks the route that applies at closing.
// Previous postimage 294562 /
// 6134868ddd60c27b8f6d9e8951c229893d1437e5cdaaeb106cf1638b6b54e7d9.
// Fresh independent certification remains required.
// SCRUM-966 PR #845, 2026-11-20. Under the owner's standing authorization
// for protected-file renewals, the document checklist and approval now
// share a reader that excludes superseded evidence. Previous postimage
// 294514 / a74e20529db1adeb5396968a2f78efa8f1ef7acbb222af17d721c69d8ce457ac.
// Exact independent reviews and the protected release gates still apply.
// SCRUM-963 moves the protected implementation behind the existing doors.
// Keep the facade and moved source covered as one change-control scope until
// required behavior guards replace the pin under the Deal domain ADR.
// SCRUM-1120, 2026-12-08: verbatim split of convex/commitments.ts. Only the import lines of this file changed, because symbols moved from ./commitments to ./utils/commitments/* and ./utils/commitmentWriters. No executable statement in this file changed.
// Owner standing approval (2026-12-05) covers pin postimages in seat-certified, green PRs. Independent review seats still apply to the exact head.
// Previous postimage: 22782 bytes, sha256 47c6675ef3b7afd792136a5a2707a69c900f427dfbd65ae56d46bed9425d702b.
~~~~

## convex/dealWorkspace.ts

~~~~text
/**
       * -- RENEWAL 2026-09-13 (2) - SCRUM-117 F3 -------------------------
       *
       * Previous reviewed postimage, superseded by the entry above:
       *
       *   bytes:  219445
       *   sha256: 5e1e348c20067a98a01409f8cc91c67d89e7a3dcfbe515b675f9a20c9906886e
       *
       * The FIRST renewal below moved the boundary helper. This one repairs a
       * leak that renewal EXPOSED, and it is the only reason the file changed
       * again.
       *
       * The owner-proxy ruling of 2026-09-13 10:36 replaced SCRUM-117's single
       * VIEW_FINANCE wall with five workflow tiers. That split the approved
       * dealer purchase amount (an APPROVAL-workflow fact) from its
       * decomposition (accounting economics behind `view:finance`). But
       * `handoverEvidenceFor` gated the amount AND its two addends on ONE
       * derived boolean, `maySeeFigures` = "may this caller see the approved
       * amount?" - coherent while they shared a class, and once they did not,
       * that boolean published `financeCompanyFundedPortionMinor` and
       * `dealerContributionMinor` to every holder of
       * `approve:finance_application` or `confirm:finance_disbursement`.
       *
       * Caught by this lane's own retiered sentinel sweep, not by a reviewer:
       * four leak assertions across `applications.get` and
       * `applications.dealCockpit`. The ruling's evidence bar - a MANAGER
       * cannot obtain the composition - is unreachable without this change,
       * and the code is in this file only.
       *
       * THE DELTA, in full:
       *
       *   1. `const projected = projectFinanceApplication(app, role)` - the
       *      SAME call that was already in this function under the first
       *      renewal, hoisted into a local rather than newly introduced;
       *   2. `visibleAmount` reads `projected.approvedDealerPurchaseAmountMinor`
       *      instead of re-deriving it from that call inline;
       *   3. two returned fields read `projected.X ?? null` instead of
       *      `maySeeFigures ? app.X ?? null : null`.
       *
       * Net +3 functional lines, -5. No new query, control flow, permission
       * check, `ctx.db` access, export or workflow behavior: it REMOVES a
       * conditional and routes two fields through the canonical projected row,
       * which makes `financeApplicationProjection` the single authority instead
       * of one of two places that had to agree. Read the hunk; do not take this
       * note's word for its scope.
       *
       * Authorized explicitly and narrowly by the owner-proxy (#scrum-215,
       * 2026-09-13), in reply to a disclosure that named this exact hunk, both
       * recomputed constants and the residuals BEFORE any of it was frozen. The
       * pin was left RED in the interim rather than renewed on my own judgement,
       * and the extension granted covers this correction and nothing wider. The
       * same ruling confirms `financedSaleNetReceivableMinor` may remain visible
       * to `confirm:finance_disbursement` as the one narrow disbursement figure,
       * which widens nothing else.
       *
       * Both constants recomputed FROM THE FILE with this test's own
       * normalization, not copied from a report, a Jira comment or a chat
       * message. The pin is not weakened, bypassed, deleted, generalized or made
       * vacuous: same two files, same exact byte + sha256 pins, negative control
       * untouched, normalization and bare-CR rejection unchanged.
       * `convex/dealWorkspace.ts` remains untouched.
       */
/**
       * -- RENEWAL 2026-09-13 - SCRUM-117 --------------------------------
       *
       * Previous reviewed postimage, superseded by the entry above:
       *
       *   bytes:  219221
       *   sha256: 8762cdd63a98cfff9a4558cd77615db95108ff073ea8509bd319c1cc49772dd8
       *
       * Renewed because the finance-application READ BOUNDARY moved out of
       * `convex/utils/tenancy.ts` and into an exhaustive allowlist,
       * `convex/utils/financeApplicationProjection.ts`. The leak SCRUM-117
       * closes is in this file's own doors — `applications.get` (VIEW_SALES)
       * and `applications.list` spread the row — so the boundary could not be
       * moved without changing what they return.
       *
       * The delta is FOUR lines: one import, and three call sites where
       * `redactSettlementEvidence(app, role)` becomes
       * `projectFinanceApplication(app, role)` (in `list`, in `get`, and in
       * `handoverEvidenceFor`). No control flow, query, predicate, permission
       * check, workflow or `ctx.db` access changed, so none of the constructs
       * this ratchet exists to catch is touched by the delta. Read the four
       * hunks; do not take this note's word for their scope.
       *
       * Renewed under explicit owner-proxy authorization, granted for exactly
       * that scope and no wider (#scrum-215, 2026-09-13, in reply to the
       * cross-lane notice posted BEFORE the change — the same order the
       * SCRUM-57 renewal followed). The instruction attached to it: rerun the
       * ratchet and the suites, freeze the successor SHA, then Sonnet MAX and
       * Codex high on that exact SHA before any merge decision.
       *
       * The pin was not weakened, bypassed, deleted, generalized or made
       * vacuous to obtain a green check: it is still an exact byte + sha256 pin
       * on the same two files, the negative control below is untouched, and
       * normalization and the bare-CR rejection are unchanged. Both constants
       * were recomputed FROM THE FILE with this test's own normalization, not
       * copied from a report, a Jira comment or a chat message.
       *
       * `convex/dealWorkspace.ts` is untouched by SCRUM-117 and keeps its
       * existing postimage.
       */
/**
       * The P3 read-model wrapper. Pinned because it is the file that composes
       * the cash-custody flag and the appraisal provenance on top of an
       * authority it must not reinterpret.
       */
// SCRUM-444 RENEWAL 2026-09-29: the financed cockpit additionally returns `pendingDepositRequests` (read-only, tenant-scoped); previous postimage bytes 9216, sha256 1eb4f689e0082d3b4fbe591cc0a3bf62924734eedf3679c7d011981565aa7ab4. Recomputed from the file with this test's own normalization.
~~~~

## convex/utils/dealSettlementFigures.ts

~~~~text
// SCRUM-928: preserves the full-file pin over decisions extracted from
// applications.ts under the same authorized implementation scope above.
// SCRUM-455: the cockpit includes the shared cash no-cost confirmation
// readback in expense reconciliation. Recheck this postimage on the
// exact candidate with the existing independent review seats.
// Previous postimage: 18635 bytes, sha256 b02d35ea76b40397707a53d0042da52dd70ce55818c7203c5c3e522278254a60.
~~~~
