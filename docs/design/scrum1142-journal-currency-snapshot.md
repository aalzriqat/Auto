# SCRUM-1142 design: a manual journal posts in the currency its preparer saved

Status: DESIGN ONLY (no code). Base: origin/main `1e3f7036d` (0 commits behind at time of writing).
Class: CRITICAL (money, two-person approval, ledger currency/scale). Needs an ADR in the branch before the first push (house rule), invariant-closure packet, Opus + second-seat review.

## Revision 2 (design attack by a fresh Opus seat, validated by the coordinator; supersedes anything below that conflicts)

Decisions: production has 0 manual-journal drafts (legacy refusal has no operator step); pending drafts ARE added to the org-currency lock; a refusal leaves no audit row; `expectedCurrency` stays optional in this backend PR; the owner reviews the Arabic.

1. Create order (blocker). The idempotency lookup runs FIRST. A replay compares `expectedCurrency` only with the draft's STORED currency and never re-resolves today's currency, so drift between create and replay never refuses a replay. Only a fresh create (no existing row) resolves and compares `expectedCurrency` with today's resolved currency. This replaces the ordering of 2.2 steps 3-4. Test: create, drift a restriction, replay with the same key and `expectedCurrency`: the original draft comes back (`alreadyCreated`), no refusal.
2. One currency rule (blocker). `canonicalCurrency(code)`: trim, upper-case, and require a supported code (the repo's `supportedCurrencyScale` table, convex/utils/money.ts); anything else is not a currency (null, refused). Create (the resolved value and `expectedCurrency`), approve and the engine hook all use it and compare canonical forms only. `" USD"` and `"usd"` canonicalise to `USD`; an unsupported code is refused. This replaces the "no normalisation" wording of 2.1 and failure 3 (a server-resolved value is canonicalised once, at the boundary, and stored canonical).
3. Tests fail for the right reason. Each red test fails against today's code on behaviour (a wrong posting or a missing refusal), not on a schema, validator or import error. Tests 5, 10-15 and 21 are "pin (already green)". Test 9 sends today's resolved currency through `accountingLedger.post` and asserts the coded error. Test 4's "to none" case sets the restriction to `""`. Test 24 filters audit rows by `resourceType`.
4. The internal door is `accountingLedger.post` (accountingLedger.ts:455), not the outbox. Test 9 targets it.
5. Lock message. Pending manual-journal drafts get their own coded refusal with its own translation. It names the reject exit (a finance user other than the preparer rejects the draft) and the one-finance-user case, and does not say "Contact support".
6. Small items. The settle audit row records `held.currency`. The new utils module needs its codegen inventory entry (and `convex/_generated/api.d.ts` by hand if the repo tracks it).
7. Screen follow-up (not this PR). The screen sends `expectedCurrency` from its resolved JOURNAL currency (the selected accounts' restriction, which part 4b already computes), never the org currency.

## 0. Invariant

A manual journal posts in exactly the currency, and with exactly the minor-unit amounts, that its preparer saw and saved. Approval never re-interprets a draft's amounts in a different currency or scale. If what approval would resolve today differs from the saved currency, approval is REFUSED with a clear error and the draft stays PENDING_APPROVAL (so a different person can reject it and it can be re-entered). Nothing is converted silently.

Causal analogical precedent (Al-Asl): `openingBalanceDrafts.currency` (convex/schema/accountingOpening.schema.ts:158-166) plus `denominationOf` / `unvouchableDenominationMessage` / `assertDenominationUnchanged` in convex/accountingCutover.ts (:108-158, :530-544). Its causal mechanism: minor-unit integers are only meaningful together with the scale of the currency they were typed in; scale is a pure function of currency; so snapshot the currency at draft time, compare by EQUALITY at approval, refuse a draft that has no snapshot. That mechanism applies here unchanged. Discarded surface noise: opening-balance-specific preflight codes, `getOrgCurrency` as the comparison source (manual journals may take their currency from an account or bank restriction, not only from the org), the client-asserted-currency-only shape (see 3.2: here the server snapshot is the authority and the client assertion is an additional optional guard).

## 1. Impact map (evidence: grep over `E:\tmp\auto-1142`, excluding node_modules; graft not used. Enumerations are of the grep at the base SHA above, not a proof about other branches)

### 1.1 Root cause, in code

- `convex/financialAudit.ts:236` `createManualJournal` calls `resolveManualJournalCurrency(...)` and DISCARDS the result. The insert at :258 stores memo, lines, accountingDate, idempotencyKey, createdBy, createdAt. No currency.
- `convex/financialAudit.ts:312` `approveManualJournal` re-resolves from the live chart and live `orgSettings`, then posts with `currency: effectiveCurrency` (:379).
- `convex/accounting/manualJournalProof.ts:71-72` the engine hook `requireManualJournalPosting` ALSO re-resolves and compares to `command.currency`. It therefore agrees with approve by construction, so it does not catch the drift. It must change in the same PR (otherwise a fixed approve is still bypassable through the internal door, see 1.3).
- `convex/utils/manualJournalValidation.ts:79-129` `resolveManualJournalCurrency` (restriction of an account or bank wins; else `orgSettings.currency`; else JOD; scale = `scaleForCurrency`, which THROWS on unsupported codes, so an unrecognised code already cannot be created or posted).

### 1.2 Writers of manual-journal drafts and rows

| Writer | File | Touches draft currency? | Change needed |
|---|---|---|---|
| createManualJournal | convex/financialAudit.ts:163 | inserts the draft | store snapshot; optional client assertion |
| approveManualJournal | convex/financialAudit.ts:284 | patches status POSTED, calls engine | compare, post in the snapshot |
| rejectManualJournal | convex/financialAudit.ts:407 | patches status REJECTED | none (it is the exit for a refused draft) |
| settleDraftFromPostedEvent | convex/accounting/manualJournalProof.ts:97 | patches POSTED from an already-posted event | none; must stay BEFORE the currency check (a posted journal is a fact; its currency is on the event) |
| engine hook requireManualJournalPosting | convex/accounting/manualJournalProof.ts:41 | read-only proof | compare to snapshot, not to a re-resolve |
| internal posting doors | `accountingLedger.post` (convex/accountingLedger.ts:455, internalMutation) and the outbox drain (convex/accountingOutbox.ts:154) | post an envelope; run the hook | covered by the hook change; the door the tests target is `accountingLedger.post` |
| requestManualJournalReversal / approveManualJournalReversal / dismissManualJournalReversal | convex/manualJournalReversal.ts | reversal requests, never draft amounts/currency (only `reversalRequestId` patched on the draft, :142) | none (see 1.5) |
| reverseAccountingEvent | convex/accounting/reversals.ts:342-343 | uses `original.currency` | none |
| e2eBootstrap seed | convex/e2eBootstrap.ts:1093 | direct insert of a draft with no currency | add currency (see 1.7) |
| Direct test inserts | accountingPhase1.test.ts (538, 634, 676), financialAudit.scrum936.test.ts:444, manualJournalAccountingDate.test.ts (185, 448, 476, 571), manualJournalPosting.scrum1057.test.ts (159, 366), openingReversalDoors.scrum858.test.ts:161, supplierPayablesReconciliation.scrum651.test.ts:328, supplierReceivablesReconciliation.scrum869.test.ts (436, 860), test-utils/manualJournalPilotFixture.ts:108 | insert drafts with no currency | those that go on to approve must add `currency`; those that only need a pending row can stay as a legacy-row fixture |

### 1.3 Readers of the draft amount and currency

- `convex/financialAudit.ts:453` `listPendingManualJournals`: returns `...draft`, so a new `currency` field reaches the screen with no query change. Query is `by_org_status`, `.collect()`, unchanged.
- `components/accounting/ManualJournalTab.tsx`: the screen scales create input AND displays pending-draft amounts with the ORG currency (`useCurrency()` line 46, `scale`/`factor` lines 48-49, display :223-226, create :110-111). It never uses the draft's own currency. This is the second half of the bug (see 3.2): even without drift, a journal whose accounts carry a currency restriction is typed at the org scale and posted at the restriction's scale.
- `convex/accountingReports.ts:1078` `pendingControlAccountDraftState`: reads draft lines only (account ids). No currency use.
- `convex/accounting/periodLifecycle.ts:205`: counts pending drafts for the close checklist. No currency use. A refused (stuck) draft keeps counting against every period close until rejected: intended, consistent with the SCRUM-50 accountingDate refusal.
- `convex/utils/financialAuditProjection.ts:179` audit projection for `resourceType === "manualJournalDrafts"`. Reads audit rows, not the draft.
- Purge/reset registries (`utils/purgeImpactMap.ts:165,332`, `utils/orgResetReferences.ts:75-76`, `utils/orgResetSurvivorPreflight.ts:54`): table-level, field-agnostic. A scalar string field adds no reference edge. No change.
- Posted side: journal entries and lines already carry `currency` (and lines `scale`) written by the engine (postingEngine.ts:623, 644-645). Reports read those. Nothing to add to the posted journal or the accounting event: both already have `currency`.

### 1.4 Schema

- Table `manualJournalDrafts` (convex/schema/generalLedger.schema.ts:305-338). Fields today: orgId, status, memo, lines[{accountId, debitMinor, creditMinor, description?, bankAccountId?}], accountingDate?, idempotencyKey, createdBy, createdAt, reviewedBy?, decidedAt?, rejectionReason?, journalEntryId?, reversalRequestId?. Indexes: by_org_status, by_org_time, by_org_idempotency.
- There is NO currency field on the draft. `journalEntries.currency` (generalLedger.schema.ts:131 area) and `accountingEvents.currency` exist on the posted side.

### 1.5 Reversal

Reversal does NOT re-resolve. `reverseAccountingEvent` reads `original.currency` from the stored `accountingEvents` row and `scaleForCurrency(original.currency)` (reversals.ts:342-343) and copies the original lines swapped. Once approval posts in the snapshot currency, the mirror inherits it. No code change. A test pins it anyway: reverse after an account restriction was changed and after the org currency was changed, mirror lines carry the original currency and scale and the original amounts swapped. (The org currency can only change while no journal exists, see 1.6, so the restriction case is the reachable one; the org case is pinned by writing the settings row directly.)

### 1.6 Org-currency lock

`convex/orgSettings.ts:150-246` locks a currency change when any of 14 probes finds a row, including `journalEntries` (any status, any category), `accountingEvents`, `openingBalanceDrafts` (PENDING_APPROVAL only, :223-226). `manualJournalDrafts` is NOT probed. Because any posted journal locks the currency, trigger 2 (org JOD to USD after a saved draft) is reachable only on an org with no journals and no other locked rows, i.e. a fresh/onboarding org. Trigger 1 (account restriction changed, `chartOfAccounts.update` :371-379 patches `currencyRestriction` with no guard at all) is reachable on any org. `orgSettings.upsert` is the only writer of an org currency change; the other two `orgSettings` inserts (:409, :458) default to JOD, equal to the no-row default.

Note on the user's pointer "financialAudit.ts:312": that line is the approval re-resolve, not part of the lock.

Pros of adding `manualJournalDrafts` PENDING_APPROVAL to the lock (a probe on `by_org_status` with `.first()`, same shape as the `openingBalanceDrafts` probe):
- Stops the org-currency trigger at its source with a message the owner sees at the moment of the change, before the preparer's work is invalidated.
- Same precedent as openingBalanceDrafts and depositRequests (comment at :205-209: PENDING only).
- One indexed read, bounded.
Cons:
- Approval refusal is already the authoritative control; the lock only removes one trigger.
- It cannot be a complete answer: restriction changes (trigger 1) and any non-`upsert` writer bypass it.
- A pending draft stuck because the preparer left or nobody else can approve blocks the currency change until a DIFFERENT finance user rejects it (reject is hardcoded second-person). A one-person organization cannot clear its own draft. The refusal text must name the way out.
- Adds one more entry to the lock list the owner must reason about.
Recommendation: ADD it (defence in depth, tiny, precedent), but state in the ADR that it is not the control; the approval refusal is.

### 1.7 Existing rows

Pending drafts created before this change have no currency. Options:
- (a) REFUSE at approval with a dedicated message, reject and re-enter. Precedent: SCRUM-50 accountingDate (financialAudit.ts:325-330) and `openingBalanceDrafts.currency` (accountingCutover.ts:153-155).
- (b) Resolve once at approval with an explicit audit row. Rejected: it is exactly the re-interpretation the invariant forbids; no record says what the preparer saw. In the common case (restriction unchanged, org currency unchanged) it would be right, but it cannot be told apart from the failing case, and a wrong guess posts a 10x or 0.1x amount into the ledger.
- (c) One-off backfill migration stamping the currency resolved today. Rejected for the same reason, and it would silently bless today's possibly drifted resolution.
Recommendation: (a). Cost is bounded by the number of pending legacy drafts; the screen lists them and a different person rejects them.
Question for owner (I did not query production): how many `manualJournalDrafts` rows are PENDING_APPROVAL in production today? Context: until part 3 (#1005) create and approve were behind the pilot switch, so the expected number is 0 or very small. The owner can check with the read-only Convex MCP `by_org_status` index. If 0, no operator step exists.
Other legacy-row consequences: E2E seed `seedLegacyManualJournalDraft` (e2eBootstrap.ts:1069-1106) writes a draft with no currency, and `playwright/tests/accounting.spec.ts` proves "approve enabled for a different person" on it. After the fix approve would be disabled/refused for a draft with no currency. The seed should gain `currency` (the seed's purpose is the two-person proof, not legacy-ness; the file already says "legacy" only because of the date). A separate legacy-no-currency E2E is optional.

### 1.8 Idempotency, authorization, tenant isolation, ledger, audit, UI

- Idempotency (create): `manualJournalFingerprint` (financialAudit.ts:146-161) covers memo, date, lines. Do NOT add currency to it: replays of legacy drafts would compare undefined vs a value and wrongly throw "key reused with different content". Instead handle the replay branch explicitly (3.2). Idempotency (approve/post): engine key is `manual_journal_<draftId>` and unchanged; a second approve returns via `settleDraftFromPostedEvent` BEFORE the currency check; a refused approve writes nothing, so it can be retried or rejected.
- Authorization: unchanged. `requireTenantAuth` MANAGE_FINANCE, `requireManualJournalDoor`, hardcoded SoD (approver != creator) stay before the new check. The new check runs after SoD and after settle.
- Tenant isolation: the snapshot is read from the draft after `draft.orgId === args.orgId`; re-resolve goes through `resolveManualJournalCurrency(ctx, args.orgId, ...)` which already rejects accounts/banks of another org.
- Ledger impact: none on the happy path (same currency, same scale, same amounts). On refusal, zero writes (Convex rolls back a throw). Journals, lines, snapshots, bank aggregates are untouched.
- Audit trail: a thrown refusal rolls back, so NO audit row is written for the refusal itself; the evidence is the unchanged draft plus the Convex function log. Making the refusal durable would need a return value instead of a throw and a write on a refusal path (changes the `approveManualJournal` contract for the screen, tests and scenario records). Recommend: keep the throw (house pattern: "a refusal throws, never catches"). Add `currency` to the `after` of `CREATE_MANUAL_JOURNAL_DRAFT` (financialAudit.ts:276) and of `POST_MANUAL_JOURNAL` (:400 and manualJournalProof.ts:115) so the saved currency is auditable.
- UI: see section 2.5.

## 2. Design

### 2.1 Schema (optional field; Convex 1.x docs: optional field, no backfill)

`convex/schema/generalLedger.schema.ts`, `manualJournalDrafts`, add beside `accountingDate`:

```
// SCRUM-1142: the currency the minor-unit line amounts were saved in, resolved by the server at creation
// (resolveManualJournalCurrency). Scale is a pure function of it, so it is the only thing stored.
// OPTIONAL only so drafts written before this field remain readable; approval REFUSES a draft without one.
currency: v.optional(v.string()),
```

Convention check. This repo adds optional fields exactly this way (openingBalanceDrafts.currency, manualJournalDrafts.accountingDate in SCRUM-50) and leaves them optional with a refusal for legacy rows; there is no `convex/migrations` directory (Glob found none). Convex's docs (docs.convex.dev/database/schemas, fetched during this design) cover `v.optional(...)` and the staged-validator workflow for TIGHTENING a validator after existing documents are migrated; they do not prescribe a backfill for a new optional field. Departure from the "optional, backfill, then required" textbook sequence: we never backfill and never make it required, because the correct value of a legacy draft is unknowable (1.7). Tightening later is possible with `.staged()` once there are no legacy pending rows (terminal-status legacy rows would still lack it, so it would stay optional in practice).
No index needed. The purge/reset registries are field-agnostic.

Stored value: `resolved.currency.toUpperCase()` (the engine uppercases currency on the event and journal; `denominationOf` demands canonical upper-case). Compared upper-cased on both sides; no aliasing or trimming.

### 2.2 Where create stores it (`createManualJournal`, financialAudit.ts:235-267)

1. `validateManualJournalLines(args.lines)` (unchanged).
2. `const { currency } = await resolveManualJournalCurrency(ctx, args.orgId, args.lines)` (today the result is dropped). `const draftCurrency = currency.toUpperCase()`.
3. NEW optional arg `expectedCurrency: v.optional(v.string())`. When present and `!== draftCurrency`, refuse BEFORE the idempotency lookup and before any write, code `MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED` (2.4). This is the create-side half of the invariant ("saw"): the screen sends the currency it converted decimals with (same shape as `assertDenominationUnchanged`, accountingCutover.ts:136-151: equality, no normalisation). The server snapshot, not the client value, is what is stored. Optional because `createManualJournal` is a contract-skew-baselined, deployed-separately door (ADR 2026-11-30 notes three baseline entries); an old client sends none and gets today's behaviour plus the snapshot.
4. Replay branch (existing key): after the fingerprint check passes, if `existing.currency !== undefined && expectedCurrency !== undefined && existing.currency !== expectedCurrency.toUpperCase()` refuse with the same code; else return `{ alreadyCreated: true, draftId }` unchanged. The replay returns the stored fact even if the live resolution has since drifted; approval will refuse it.
5. Insert adds `currency: draftCurrency`. Audit `after: { lines: args.lines.length, currency: draftCurrency }`.

### 2.3 Where approve compares (`approveManualJournal`, financialAudit.ts:284-405)

New small leaf module `convex/utils/manualJournalSnapshot.ts` (not inside financialAudit.ts, which is size-ceilinged; not inside manualJournalValidation.ts, which stays the resolver) exporting ONE rule used by approve and the hook:

```
requireDraftCurrencyUnchanged(ctx, orgId, draft): Promise<string /* canonical saved currency */>
  1. saved = draft.currency; if undefined or saved !== saved.toUpperCase() or denominationOf(saved) === null
        -> throw coded MANUAL_JOURNAL_CURRENCY_UNRECORDED   (legacy / malformed row)
  2. { currency } = await resolveManualJournalCurrency(ctx, orgId, draft.lines)   // all existing account/bank/active/line-count refusals still apply
  3. if currency.toUpperCase() !== saved
        -> throw coded MANUAL_JOURNAL_CURRENCY_CHANGED { savedCurrency, currentCurrency }
  4. return saved
```
`approveManualJournal`: order stays: auth, door, load, org check, status, SoD, `settleDraftFromPostedEvent` (returns early for an already-posted draft), `validateManualJournalLines`, `requireManualJournalMemo`, THEN `const effectiveCurrency = await requireDraftCurrencyUnchanged(...)` in place of line 312, then the existing accounting-date and period checks, then `postAccountingEvent({ currency: effectiveCurrency })`. The posted amounts are the draft's `lines` verbatim via `manualJournalPayloadOf`, unchanged.
Order question: should the currency refusal come before the date/period refusals? Yes (it sits where the old resolve was), so the most fundamental refusal is reported first and a currency-drifted draft is never reported as merely "period closed".

Engine hook `requireManualJournalPosting` (manualJournalProof.ts:71-72): replace the re-resolve-and-compare with `const saved = await requireDraftCurrencyUnchanged(ctx, command.orgId, draft); if (saved !== command.currency.toUpperCase()) throw unverified();`. Result: no caller (approve, the internal outbox door, a future caller) can post a draft in any currency but its snapshot, and none can post a legacy or drifted draft. The hook throws the coded refusal (safe text), not the generic `unverified()`, for steps 1 and 3.

No change to `reverseAccountingEvent`, the posting rule, `resolveManualJournalCurrency` itself, or the engine.

### 2.4 Error codes and translated messages

Pattern: `ConvexError({ code, message, ...scalarPlaceholders })` (`throwAppError` emits only code and message, so use `new ConvexError({...})` for placeholders, as saleCompletion.ts:600 does with `baseCurrency`). Register in `AppErrorCode` (convex/utils/errors.ts, near :526-535). The client shows `ServerError_<code>` via `getLocalizedErrorMessage` (lib/errors.ts:130-170); Arabic lives in a new `lib/i18n/domains/manualJournalCurrencyErrors.ts` (`defineBilingualMessages`, registered in lib/i18n/dictionaries.ts En block ~:68 and Ar block ~:126), pinned by a test that the English dictionary text equals the thrown English text (pattern: lib/i18n/scrum1082Errors.test.ts).

| Code | Thrown by | English (thrown, equals dictionary) | Arabic |
|---|---|---|---|
| `MANUAL_JOURNAL_CURRENCY_CHANGED` | approve, hook | "This journal was saved in {savedCurrency}, but it would now post in {currentCurrency} because the currency of an account on it, or of the organization, changed after it was prepared. Nothing was posted and the draft is unchanged. Reject it, then enter the journal again." | "حُفظ هذا القيد بعملة {savedCurrency}، لكنه سيُرحَّل الآن بعملة {currentCurrency} لأن عملة أحد حساباته أو عملة المنشأة تغيّرت بعد إعداده. لم يُرحَّل أي شيء ولم تتغيّر المسودة. ارفضه ثم أدخل القيد من جديد." |
| `MANUAL_JOURNAL_CURRENCY_UNRECORDED` | approve, hook | "This manual journal was prepared before its currency was recorded, so its amounts cannot be safely posted. Nothing was posted. Reject it and enter the journal again." | "أُعدّ هذا القيد اليدوي قبل تسجيل عملته، لذلك لا يمكن ترحيل مبالغه بأمان. لم يُرحَّل أي شيء. ارفضه ثم أدخل القيد من جديد." |
| `MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED` | create | "These amounts were entered in {enteredCurrency}, but this journal would be saved in {currentCurrency}. Nothing was saved. Reload the form and enter the amounts again." | "أُدخلت هذه المبالغ بعملة {enteredCurrency}، لكن القيد سيُحفظ بعملة {currentCurrency}. لم يُحفظ أي شيء. أعد تحميل النموذج وأدخل المبالغ من جديد." |

Arabic wording to be reviewed by an Arabic reader before merge (I drafted it; not verified by a native reviewer).
Rejected alternative: reuse the plain-string `ConvexError("...")` of the opening-balance precedent. It shows English only; the screen is bilingual and the owner reads Arabic, and coded errors are the repo's translation mechanism.

### 2.5 UI (second PR, after the backend is deployed: backend-first rule)

- `ManualJournalTab` create: read the journal currency from `manualJournalCurrency.getManualJournalOrgCurrency` (SCRUM-1143, already on main; part 4b of SCRUM-1057 is its consumer) instead of `useCurrency()`, scale from it, and send `expectedCurrency`. A refusal toast uses `getLocalizedErrorMessage`.
- Pending cards: format each draft in `draft.currency` (scale from that currency), not the org currency, so the approver sees what the preparer saved. A draft with no `currency` shows a rose "prepared before its currency was recorded" notice (like `LegacyDraftNoDate`, ManualJournalTab.tsx:237-241), disables Approve (like `!hasDate`), and leaves Reject enabled.
- Refusal on approve: the existing `handleApprove` catch shows the localized message in a toast; the draft stays in the list with Reject available. Keep the approve button enabled for a draft that HAS a currency (the drift is only known at the server); optionally the card lists the saved currency.
- Verification per house rule: desktop and mobile, English and Arabic, RTL, loading, empty and error states. Worktrees cannot run the signed-in app (no Clerk secret), so rendered check is after deploy; component tests with mocked Convex now.
- Contract-skew: touching `createManualJournal` args (backend PR) and its client calls (screen PR) stales the baselined entries in `scripts/contractSkew/needs-evidence-baseline/components+accounting+=manual=journal=tab.tsx.json`; renew per the evidence-blobs precedent and run `--check-evidence` before push.

### 2.6 PR plan

PR 1 (backend, money): ADR (`docs/adr/2026-12-15-manual-journal-currency-snapshot.md`) in the branch first; schema field; `manualJournalSnapshot.ts`; create/approve/hook changes; `orgSettings` lock probe; error codes + i18n domain + test; fixtures/seed updates; scenario records + SCRUM-486 matrix row (`SCRUM-50-manual-journal`) update. PR 2 (screen): as 2.5. Only one PR in review at a time.

## 3. Five ways this fix could be wrong (predicted before coding)

1. The hook still re-resolves, or compares to the wrong thing. If only `approveManualJournal` is fixed, the internal door (`accountingLedger.post`, accountingLedger.ts:455) can post a drifted or legacy draft, because the hook agrees with whatever is live. Mitigation: the single shared function drives both; a test posts through the hook/internal door with a drifted draft and expects a refusal.
2. Check order lets a posted draft be refused or a refused draft be half-written. If the currency check runs before `settleDraftFromPostedEvent`, a draft whose journal already posted (internal door) could be refused and left pending, stranding a posted journal behind a pending draft (the round-2 defect). Likewise any write placed before the check would be rolled back only because it throws; a future refactor to return-instead-of-throw would commit it. Mitigation: check sits after settle and before any write; test that a settled draft is unaffected by later drift and that a refusal leaves draft, journals, lines, snapshots and audit rows unchanged.
3. The comparison is a false positive or a false negative on the canonical form. Raw `account.currencyRestriction` may be lower case or malformed; engine uppercases; `denominationOf` rejects non-canonical. A case-only difference could wrongly refuse a good draft, or a stored value could bypass equality (undefined passes a truthiness check, `""`, "jod"). Mitigation: store upper-case canonical, compare upper-cased, treat missing or non-canonical as UNRECORDED, tests for undefined, empty string and lower case.
4. The preparer never "saw" the stored currency. The screen scales with the org currency, the server may resolve a restricted account's currency; the snapshot would then faithfully record a currency the preparer did not see, and approval would post it (no drift, so no refusal) at a different scale: the same money bug without any change between create and approve. Mitigation: `expectedCurrency` on create (2.2) and the screen reading and sending the currency in PR 2. Residual risk: until PR 2 ships, old clients send no assertion and this case stays open; it must be stated in the PR and Jira, not claimed fixed. Also the assertion is only as strong as the client's honesty, and the server snapshot, not the client string, is stored.
5. Tests or fixtures pass vacuously, or legacy fixtures silently break. About 14 tests insert drafts directly with no currency (1.2); those that approve will newly fail, tempting a blanket `currency: "JOD"` that makes drift tests pass for the wrong reason. A scenario where the restriction is changed to the SAME currency, or the org is on JOD and the draft is stamped JOD, proves nothing. Mitigation: failing-first tests (section 4) run against `origin/main` first and must go red for the right reason; a green control per refusal (same fixture, no drift, approves); mutants on changed lines only (<= 20): drop the comparison, compare to org currency, skip hook change, remove `toUpperCase`. Also: the seeded Playwright draft (e2eBootstrap.ts:1093) and the SCRUM-795 legacy-draft spec depend on an approvable draft with no currency; if not updated, a trusted E2E lane goes red.

Further risks noted, lower: lock probe adds a refusal path to `orgSettings.upsert` that existing tests of the lock list may enumerate; a single-person org cannot clear a draft that blocks a currency change (1.6); the refusal leaves no audit row (1.8).

## 4. Test list (failing first: each must be RED on origin/main `1e3f7036d`, then GREEN, each with a green control)

Backend, convex-test, fixture `seedManualJournalWorld` (poster creates, reviewer approves). New file `convex/manualJournalCurrencySnapshot.scrum1142.test.ts` unless noted. The third column is the expected result.

| # | Name | Expected |
|---|---|---|
| 1 | create stores the resolved currency on the draft (org USD, unrestricted) | draft.currency === "USD" |
| 2 | create stores a restricted account's currency over the org currency (account restricted to USD, org JOD) | draft.currency === "USD" |
| 3 | trigger 2: org currency JOD, draft of 12500 minor, org currency changed to USD directly in settings, approval refused | rejects with code MANUAL_JOURNAL_CURRENCY_CHANGED, savedCurrency JOD, currentCurrency USD; draft still PENDING_APPROVAL; zero journals, lines, events, snapshot rows; no new audit row. RED on main: it posts USD 125.00 |
| 4 | trigger 1: restriction on an account changed from none to USD (and from USD to none, and USD to AED) between create and approve | refused with MANUAL_JOURNAL_CURRENCY_CHANGED each time; nothing posted. RED on main |
| 5 | control: no change between create and approve posts in the saved currency | journal.currency, event.currency and line.currency equal the snapshot; line scale equals scaleForCurrency(snapshot); amounts equal the draft's minor units |
| 6 | a refused draft can be rejected by a different person and the journal re-entered and approved in the new currency | reject succeeds; new draft stores the new currency; approval posts in it |
| 7 | a legacy draft with no currency is refused at approval | rejects with MANUAL_JOURNAL_CURRENCY_UNRECORDED; nothing posted; draft pending; reject still works |
| 8 | malformed saved currency ("", "jod", "XYZ") is refused as UNRECORDED | same as 7 for each |
| 9 | hook/internal door: posting a drifted draft's envelope through the engine (outbox ingress) is refused | rejects; nothing posted. RED on main |
| 10 | hook: an envelope whose `currency` differs from the snapshot (resolution unchanged) is refused | rejects with the generic "could not be verified"; nothing posted |
| 11 | a draft already posted by the internal door settles on its journal even after the restriction or org currency changed | approve returns the posted journal id; draft POSTED; no second journal |
| 12 | approve twice (second after success) returns the stored result | no second journal; unchanged by this fix |
| 13 | SoD precedes the currency check | creator approving a drifted draft gets the SoD error, not the currency error |
| 14 | tenant isolation: an approver of org B cannot approve org A's draft; a draft whose lines name another org's account is refused before the snapshot comparison matters | existing refusals unchanged |
| 15 | reversal after a restriction change uses the original currency and scale | mirror lines currency/scale/amounts equal the original (swapped sides); `reverseAccountingEvent` never reads the chart |
| 16 | create with `expectedCurrency` equal to the resolved one saves | draft.currency equals it |
| 17 | create with `expectedCurrency` that differs (screen scaled JOD, restricted account USD) is refused | code MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED; no draft row; no audit row |
| 18 | create with no `expectedCurrency` (old client) still saves and stores the snapshot | draft.currency set |
| 19 | idempotent replay of the same key returns the same draft, even after the org/account currency drifted | alreadyCreated true, one row, snapshot unchanged |
| 20 | replay with the same key and a different `expectedCurrency` is refused | NOT_AS_ENTERED; one row |
| 21 | replay of a legacy draft (no currency) with the same content still returns alreadyCreated | fingerprint unchanged; no "reused with different content" |
| 22 | org-currency lock: switching org currency while a manual journal draft is PENDING_APPROVAL is refused; allowed again once the draft is rejected; a POSTED/REJECTED draft alone does not lock (a posted journal locks through journalEntries) | refusal text names the pending manual journal and the way out |
| 23 | the thrown English text of each new code equals the English dictionary text; Arabic is non-empty, contains Arabic script and differs (file `lib/i18n/manualJournalCurrencyErrors.test.ts`) | pass |
| 24 | audit: CREATE_MANUAL_JOURNAL_DRAFT and POST_MANUAL_JOURNAL rows carry `currency` | present and equal the snapshot |
| 25 | list: `listPendingManualJournals` returns `currency` per draft and undefined for a legacy row | present |

Records: each money scenario above becomes a `regression/scenarios/money/*.scenario.json` (steps, inputs, expected, ruling id SCRUM-1142 and the owner's invariant ruling, `matrixRow: "SCRUM-50-manual-journal"`, impl file and test name), de-duplicated against the existing `manual-journal-*` records; the permission scenarios are unchanged. `test-utils/pilotConfigParity.test.ts` (literal `vi.spyOn`/`vi.mock` targets only) and the contract-skew `--check-evidence` run before push.

Screen (PR 2, component tests with mocked Convex): pending card shows the draft's own currency scale; a legacy draft shows the notice and a disabled Approve with Reject enabled; the create call carries `expectedCurrency`; a coded refusal renders the Arabic and English text; RTL and mobile rendering recorded after deploy.

## 5. Open questions for the owner

1. How many `manualJournalDrafts` are PENDING_APPROVAL in production today? (Not queried by me.) If non-zero, who rejects them and re-enters them before or right after the release? Recommendation (a) refuse.
2. Confirm adding pending manual-journal drafts to the org-currency lock (recommended: yes, as defence in depth) given the one-person-org limitation.
3. Accept that the refusal leaves no audit row (throw rolls back), or require a durable refusal record (would change the approve contract and the screen).
4. Accept `expectedCurrency` on create as optional in PR 1 with the screen sending it in PR 2, and the stated residual risk until PR 2 deploys. Later tightening to required would break old clients (SCRUM-50 lesson).
5. The drafted Arabic texts need a native review.

## 6. Evidence boundary

VERIFIED by reading source at `1e3f7036d` (file and line references above); INSPECTED, not executed: no test was run, no production data was read. The impact-map enumerations are grep results at this SHA, not proof of other branches or of runtime-built call paths (Convex `api` string access, scripts). Docs: Convex schema docs fetched once (staged validators, optional fields); the broader "migrations" guidance and the Convex Migrations component were not checked, and the repo has no migrations directory.
