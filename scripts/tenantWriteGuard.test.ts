/**
 * Contract test for the cross-tenant write shape (audit roadmap item 6).
 *
 * Two Criticals shipped because three of five structurally identical `org*`
 * modules bridged the gap between "the caller may act in org X" and "this row
 * belongs to org X", and two did not — and nothing in the toolchain could tell
 * them apart. Fixing the two instances does not stop the sixth module. This
 * does.
 *
 * The self-tests below come first on purpose: a guard nobody has watched fail is
 * not a guard. They pin that the analyzer flags the exact pre-fix source of
 * `orgPipelineStages.update` and clears the post-fix source, so a future edit
 * that neuters the analyzer fails here rather than silently passing everything.
 */
import { describe, expect, test } from "vitest";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import ts from "typescript";
import { auditConvexBackend, findUnguardedTenantWrites, summarizeCoverage } from "./tenantWriteGuard";

const CONVEX_ROOT = path.resolve(__dirname, "..", "convex");

function managementMutation(name: string) {
  const file = path.join(CONVEX_ROOT, "openingManagementSettlement.ts");
  const source = readFileSync(file, "utf8");
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer && ts.isCallExpression(declaration.initializer)) {
        const options = declaration.initializer.arguments[0];
        if (!options || !ts.isObjectLiteralExpression(options)) throw new Error("Management mutation options unavailable");
        const handler = options.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(parsed) === "handler");
        if (!handler || !ts.isPropertyAssignment(handler) || !ts.isArrowFunction(handler.initializer) || !ts.isBlock(handler.initializer.body)) {
          throw new Error("Management handler body unavailable");
        }
        return { source, parsed, statement, body: handler.initializer.body };
      }
    }
  }
  throw new Error(`Management mutation ${name} unavailable`);
}

describe("management mutation tenant coverage", () => {
  test.each(["draft", "draftFromObservation", "approve", "reject"])("%s is actually inside the analysed org-scoped surface", name => {
    const actual = managementMutation(name);
    const directory = mkdtempSync(path.join(tmpdir(), "autoflow-management-tenant-"));
    try {
      writeFileSync(path.join(directory, "management.ts"), `\n${actual.statement.getText(actual.parsed)}\n`);
      expect(summarizeCoverage(directory)).toEqual({ totalMutations: 1, analysed: 1, skippedNoArgsBlock: 0, skippedNoOrgId: 0 });
    } finally {
      // The cleanup target is the bounded temporary directory this test created.
      expect(path.dirname(path.resolve(directory))).toBe(path.resolve(tmpdir()));
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("legacy draft caller id remains visible to the actual write detector", () => {
    const actual = managementMutation("draft");
    const insertion = actual.body.getStart(actual.parsed) + 1;
    // A future unchecked patch must not hide behind shared validators or shared operation code.
    const mutant = actual.source.slice(0, insertion) + '\nawait ctx.db.patch(args.openingDraftId, { status: "POSTED" });\n' + actual.source.slice(insertion);
    expect(findUnguardedTenantWrites(mutant, "openingManagementSettlement.ts")).toEqual([{
      file: "openingManagementSettlement.ts", functionName: "draft", kind: "mutation", writes: ["patch(args.openingDraftId)"],
    }]);
  });
});

/** Verbatim shape of `orgPipelineStages.update` as it shipped, pre-fix. */
const VULNERABLE = `
export const update = mutation({
  args: {
    orgId: v.id("organizations"),
    stageId: v.id("orgPipelineStages"),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    const { stageId, orgId, ...fields } = args;
    await ctx.db.patch(stageId, fields);
  },
});
`;

/** The same handler with the ownership check restored. */
const GUARDED = `
export const update = mutation({
  args: {
    orgId: v.id("organizations"),
    stageId: v.id("orgPipelineStages"),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    await requireOwnedRow(ctx, args.orgId, "orgPipelineStages", args.stageId);
    const { stageId, orgId, ...fields } = args;
    await ctx.db.patch(stageId, fields);
  },
});
`;

/** The hand-written form the three correct siblings used. */
const GUARDED_BY_HAND = `
export const remove = mutation({
  args: {
    orgId: v.id("organizations"),
    sourceId: v.id("orgLeadSources"),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    const source = await ctx.db.get(args.sourceId);
    if (!source || source.orgId !== args.orgId) {
      throw new ConvexError("Lead source not found.");
    }
    await ctx.db.delete(args.sourceId);
  },
});
`;

describe("tenantWriteGuard analyzer", () => {
  test("flags the shape that shipped as a Critical", () => {
    const found = findUnguardedTenantWrites(VULNERABLE, "orgPipelineStages.ts");
    expect(found).toHaveLength(1);
    expect(found[0].functionName).toBe("update");
    expect(found[0].writes).toEqual(["patch(stageId)"]);
  });

  test("clears the same handler once requireOwnedRow is added", () => {
    expect(findUnguardedTenantWrites(GUARDED, "orgPipelineStages.ts")).toEqual([]);
  });

  test("clears the hand-written get + orgId check the correct siblings used", () => {
    expect(findUnguardedTenantWrites(GUARDED_BY_HAND, "orgLeadSources.ts")).toEqual([]);
  });

  test("follows an id through a loop over an id array", () => {
    const source = `
export const reorder = mutation({
  args: {
    orgId: v.id("organizations"),
    orderedIds: v.array(v.id("orgPipelineStages")),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    for (let i = 0; i < args.orderedIds.length; i++) {
      await ctx.db.patch(args.orderedIds[i], { order: i });
    }
  },
});
`;
    const found = findUnguardedTenantWrites(source, "orgPipelineStages.ts");
    expect(found).toHaveLength(1);
    expect(found[0].writes).toEqual(["patch(args.orderedIds[i])"]);
  });

  test("ignores writes to ids the handler looked up itself", () => {
    // `row` is not caller-supplied, so there is nothing to tie back to the org.
    const source = `
export const touch = mutation({
  args: {
    orgId: v.id("organizations"),
    leadId: v.id("leads"),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId);
    const row = await ctx.db
      .query("notes")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .first();
    if (row) await ctx.db.patch(row._id, { seen: true });
  },
});
`;
    expect(findUnguardedTenantWrites(source, "notes.ts")).toEqual([]);
  });

  test("ignores handlers that take no orgId", () => {
    const source = `
export const adminTouch = mutation({
  args: {
    leadId: v.id("leads"),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.leadId, { seen: true });
  },
});
`;
    expect(findUnguardedTenantWrites(source, "adminLeads.ts")).toEqual([]);
  });
});

describe("the analyzer's coverage does not shrink silently", () => {
  // A guard that quietly stops looking is worse than no guard: green then means
  // "nothing examined". These numbers make a shape the parser cannot read — args
  // hoisted into a shared validator const, say — fail here instead of passing.
  // If a real change moves them, update them in the same commit, deliberately.
  // Moved from 417/276 by #154, which added `leads.addNote` (guarded with
  // requireOwnedRow) and `memberships.setLeadAutoAssignmentExcluded` (guarded
  // with an explicit `membership.orgId !== args.orgId`). Both were checked by
  // hand before this pin was raised — the point of the pin is that raising it is
  // a decision someone made, not something a test run did on its own.
  //
  // Then 419→420 by #156's `adminBroadcasts.fanOutToAllOrgs`, which lands in
  // `skippedNoOrgId` rather than `analysed`. That is correct, not a hole: it
  // takes a `broadcastId` and no `orgId`, so there is no "the org you named"
  // for a write to escape from. It is an internalMutation reachable only from
  // `create`, which is requireSuperAdmin-gated, and its cross-org writes are
  // the entire point of a platform-wide broadcast.
  //
  // Then 420→421 by `adminSystem.pruneOperationalLogs`, a global-diagnostics
  // sweep with no orgId. SCRUM-807 removed it (421→420 again) so no code path
  // deletes operational records; the shifts recorded below are net of that.
  //
  // Then 421→422 by `migrations.backfillVehicleAggregate`, which seeds the
  // vehicle aggregate from existing rows. Also `skippedNoOrgId`, and also
  // correct: it takes a pagination cursor and no orgId, walks every org's
  // vehicles by design, and writes only to the aggregate component — it never
  // patches a caller-supplied row, so there is no tenant boundary to cross.
  //
  // Then 422→426 by the customer/lead/membership backfills and
  // `migrations.rebuildVehicleAggregates`, which extend that same pattern to
  // the four aggregates the dashboard counts now come from. Every one of them
  // is an internalMutation that takes no orgId, walks or clears every org by
  // design, and writes only to aggregate components — none patches a
  // caller-supplied row.
  //
  // `skippedNoArgsBlock` moved 5→9 in the same change, and that shift is worth
  // reading carefully because it looks like coverage loss. The four backfills
  // declare `args: BACKFILL_ARGS` — a shared const rather than an inline object
  // literal — and the analyzer only recognises a literal. So they are skipped
  // for *lack of a parsable args block* instead of for *having no orgId*. Both
  // are skip categories, so no mutation moved out of `analysed`: that count is
  // unchanged at 278, which is the number this pin exists to protect. The one
  // pre-existing function affected is `backfillVehicleAggregate`, which moved
  // between the two skip buckets when it adopted the shared args — hence
  // `skippedNoOrgId` staying at 139 rather than rising.
  //
  // Then 426→428 by `migrations.rebuildCustomerAggregate` and
  // `facebookEngagement.saveCustomerDisplayName`, both `skippedNoOrgId`.
  // The rebuild takes only a batch size and clears every org's tree by design.
  // `saveCustomerDisplayName` does take a caller-supplied `customerId` with no
  // orgId beside it, which is the shape this analyzer exists to catch — but it
  // is an internalMutation whose only caller is the enrichment action, handing
  // back a customerId the webhook handler just resolved for that org, and it
  // is the exact mirror of `instagramEngagement.saveCustomerDisplayName` that
  // this pin already covers. `analysed` is unchanged at 278.
  //
  // Then 428→429 by `notifications.continueMarkAllAsRead`, and this one moves
  // `analysed` 278→279 rather than a skip bucket — the first addition in a
  // while that the analyzer actually inspects. It takes an `orgId` and a
  // `userId`, so it has the shape the guard cares about, and it clears: the
  // rows it patches come from its own `by_org_user_read` index lookup scoped to
  // that org, never from a caller-supplied document id. Coverage going up is
  // the good direction; if a later edit made it write a caller-supplied id, the
  // guard would fail rather than this pin.
  //
  // Then 429→430 by `orgFinancialReset.resetOrgFinancialData`, also raising
  // `analysed` 279→280. It takes an `orgId` and deletes rows, which is exactly
  // the shape this analyzer exists for — and it clears, because every row it
  // deletes comes from its own `q.eq("orgId", args.orgId)` filter rather than a
  // caller-supplied document id. Of everything pinned here this is the one
  // where that guarantee matters most, so it is also covered directly by a
  // cross-tenant test in `orgFinancialReset.test.ts`.
  //
  // Then 430→431 by `accountingCutover.postOpeningBalanceDirect`, raising
  // `analysed` 280→281. It takes an `orgId` and writes, so the analyzer
  // inspects it, and it clears: the only caller-supplied ids it touches are
  // `accountId`s, each re-fetched and checked against the org inside the
  // shared poster before anything is written.
  // Then 431→432 by `migrateRoles.backfillVehicleValuationPermissions`, raising
  // `skippedNoOrgId` 141→142 while leaving `analysed` at 281. It is an
  // `internalMutation` with an empty args block, so it takes no `orgId` for the
  // analyzer to check — it is a one-time backfill that sweeps every org's roles
  // deliberately, and being internal it is unreachable from a client.
  //
  // Then 432→433 by `migrations.reconcileVehicleHolds`, raising `analysed`
  // 281→282. It takes an `orgId` and patches vehicles, so the analyzer
  // inspects it, and it clears: every vehicle it touches comes from its own
  // `by_org` index read, never from a caller-supplied id.
  //
  // Then 433→435 by `websites.addLeadBlocklistEntry` and
  // `websites.removeLeadBlocklistEntry` — the write path the public-lead
  // blocklist never had. Both land in `analysed` (282→284), and both skip
  // buckets are unchanged at 9 and 142, so this is coverage going up rather
  // than anything moving out of inspection.
  //
  // `addLeadBlocklistEntry` takes an `orgId` and writes, so the analyzer looks
  // at it, and it clears: the only row it patches is one its own
  // `by_org_kind_valueHash` lookup returned — that index pins `orgId` as an
  // equality term, so the row cannot be another tenant's. It takes no
  // caller-supplied document id at all.
  //
  // `removeLeadBlocklistEntry` is the one that matters here. It takes an
  // `orgId` *and* a caller-supplied `entryId` and deletes by it, which is
  // exactly the shape the two shipped Criticals had, so it goes through
  // `requireOwnedRow(ctx, args.orgId, "websiteLeadBlocklist", args.entryId)`
  // before the delete. `websites.test.ts` covers that directly with a member of
  // org A naming org A honestly and passing org B's entry id — the case
  // `requireTenantAuth` alone waves through.
  //
  // Then 435→436 by `tasks.softDelete`, the delete path the tasks table's
  // soft-delete columns were declared for but never given. It lands in
  // `analysed` (284→285) and both skip buckets are unchanged at 9 and 142, so
  // this is coverage going up rather than anything dropping out of inspection.
  //
  // It is squarely the shape this analyzer exists for: it takes an `orgId` and
  // a caller-supplied `taskId` and patches by that id, exactly how the two
  // shipped Criticals were written. So it goes through
  // `requireOwnedRow(ctx, args.orgId, "tasks", args.taskId)` before the patch.
  // That guard is not decorative here — it was verified by writing the handler
  // with only `requireTenantAuth` plus an `isDeleted` check first and watching
  // `tasks.test.ts`'s cross-tenant case fail with the delete *succeeding*
  // (org B's member removed org A's task). Adding the line is what turns it
  // green, so the test discriminates between the real fix and the plausible
  // near-miss rather than merely passing.
  // Then 436→437 by `socialInboxBackfill.collapseArtificialSurname`, which
  // drops a surname the contact never had — the first name repeated, or the
  // placeholder's "Contact" left beside a real name by the old splitter. It lands in `skippedNoOrgId` (142→143) rather than `analysed`,
  // because it takes no `orgId` — so it is worth saying why that is not a hole.
  // It is an `internalMutation`, unreachable from any client, and its only
  // caller is `resyncContactNames`, which authenticates the manager against the
  // org first and then passes ids that came from `getUnresolvedSocialCustomers`
  // for that same org. The id is therefore never caller-supplied in the sense
  // this analyzer guards against; adding an `orgId` argument would let a caller
  // name a pairing rather than prevent one. `analysed` is unchanged at 285, so
  // nothing dropped out of inspection.
  // Then 437→439 / 285→287 by two mutations landing in the same release, each
  // adding one to both counts:
  //
  // `vehicles.markSourcedVehicleArrived` (#199) records that a special-order
  // car reached the dealership. It takes an `orgId` and a caller-supplied
  // `vehicleId`, so it lands in `analysed` and is held to the
  // `requireOwnedRow` rule — which it satisfies: the handler resolves the
  // vehicle through `requireOwnedRow(ctx, args.orgId, "vehicles",
  // args.vehicleId)` before touching it, so naming another org's vehicle id
  // cannot reach the patch.
  //
  // `migrations.cleanupDanglingAcceptedStatuses` (#200) strips finance-company
  // references to deleted customer statuses. It takes an `orgId` so it lands in
  // `analysed`, and it needs no `requireOwnedRow`: every row it touches is
  // reached by walking `financeCompanies.by_org` from that same `orgId`, so no
  // document id is caller-supplied and there is nothing for a caller to point
  // elsewhere.
  // Then 439→443 by the four mutations that model the dealer side of a
  // financed sale:
  //
  // `financingEconomics.recordSubmittedQuotation`, `.recordAppraisal` and
  // `.approveDealerPurchaseAmount` each take an `orgId` and a caller-supplied
  // `applicationId`, so all three land in `analysed` (287→290) and are held to
  // the `requireOwnedRow` rule. Each satisfies it inline — the ownership check
  // is written out in the handler rather than behind a shared loader, since
  // this analyzer only accepts proof it can see and "the check is somewhere
  // else" is the shape that shipped two Criticals.
  //
  // `migrateFinancingEconomics.backfillFinancingEconomics` takes no `orgId` at
  // all — it paginates `financeCompanies` and then `financeApplications`
  // directly — so it lands in `skippedNoOrgId` (143→144) with no
  // caller-supplied id to point anywhere.
  //
  // Then 443→444 / 290→291 by `financingEconomics.reopenApproval`, which
  // withdraws an approved purchase amount so a deal can be re-quoted. It takes
  // an `orgId` and a caller-supplied `applicationId`, so it is held to the
  // `requireOwnedRow` rule and satisfies it inline like its three siblings.
  // Then 444→445 / 291→292 by `financingEconomics.resolveFinancingReconciliation`,
  // which clears the flag marking a deal's financing figures as needing review.
  // It takes an `orgId` and a caller-supplied `applicationId`, so it is held to
  // the `requireOwnedRow` rule and satisfies it inline like its siblings.
  // Then 445→446 / skippedNoOrgId 144→145 by one mutation from main, with
  // `analysed` deliberately unchanged:
  //
  // `migrateCommissionAccruals.backfillCommissionAccruals` accrues the
  // commission backlog left by the move to earned-time recognition. It is an
  // internalMutation that walks every organization by pagination and takes no
  // `orgId` at all — there is no caller and no caller-supplied id — so it is
  // correctly outside the analysed surface rather than exempted from it.
  //
  // Both sides of that merge moved skippedNoOrgId 143→144 independently — the
  // base branch via backfillFinancingEconomics, main via
  // backfillCommissionAccruals — so the merged figure is 145, not the 144
  // either side carried alone. Taking either verbatim would have silently
  // un-pinned one migration from the guard.
  //
  // Then 446→455 / 292→301 by the nine mutations in `financeDealCosts`, which
  // records what a financed deal actually cost and who is holding the money:
  // `recordDealFee`, `recordActualFeeAmount`, `reconcileDealFee`,
  // `voidDealFee`, `openDealCustody`, `recordCustodyMovement`,
  // `reconcileDealCustody`, `recordLegalInvoice` and `classifyDealAccounting`.
  //
  // Every one takes an `orgId` alongside a caller-supplied id — an
  // `applicationId`, a `feeId` or a `custodyId` — so all of them land in
  // `analysed` and are held to the `requireOwnedRow` rule, satisfied inline.
  //
  // Three take a second caller-supplied id. Two of those (`recordDealFee` and
  // `recordActualFeeAmount`, via `custodyId`) are second ROW ids and get their
  // own `requireOwnedRow`, plus an explicit check that the row belongs to this
  // DEAL — a custody record in the right organization can still belong to a
  // different application. `openDealCustody`'s second id is a `userId`, which
  // is proved by a `memberships` lookup instead, closing the same hole by a
  // different route. `recordCustodyMovement`'s reversal path adds a fourth
  // second-row-id check on `financeDealCustodyEntries`.
  //
  // Then 455→456 / 301→302 by `financeDealCosts.reopenDealCustody`, which
  // undoes a reconciliation so a closed custody record can be corrected. Same
  // shape as its siblings.
  //
  // `analysed` moving up by exactly the number of new mutations is the signal
  // to check for — going up by less would mean one slipped into a skipped
  // bucket, which is the direction that hides an unguarded write.
  //
  // Then 456→458 / 302→304 by two mutations in `sourcingPayables` that record
  // what a supplier has actually been paid on a consigned vehicle:
  // `recordPartialPayment` and `setDisputed`. Both take an `orgId` and a
  // caller-supplied `payableId`, so both land in `analysed` and are held to the
  // ownership rule. Both satisfy it the same way their sibling `markPaid`
  // always has — loading the row and refusing it when `payable.orgId` is not
  // the named org — which is what `requireOwnedRow` does, written out where the
  // analyzer can see it.
  // Then 458→459 / 304→305 by `migrateConsignedSaleBasis`, which restates
  // historical consigned sales from principal to agent basis. It takes an
  // optional `orgId` so a dealership can be migrated on its own, which is what
  // puts it in `analysed`. It writes no caller-supplied document id — the only
  // other argument is an opaque pagination cursor — and every row it touches is
  // reached by walking from that org, so the ownership rule is satisfied by
  // construction rather than by a check.
  //
  // RECOMPUTE these, never resolve a conflict by taking one side. Two branches
  // have already each moved the same counter independently, and picking either
  // number silently under-reports the merged surface.
  // Then 440→445 / 287→288 / skippedNoArgsBlock 9→13 by the five Social Inbox
  // aggregate migrations, which seed and repair the trees behind
  // `socialInbox.platformStats`:
  //
  // `backfillInstagramEventAggregate`, `backfillFacebookEventAggregate`,
  // `backfillInstagramSocialContacts` and `backfillFacebookSocialContacts` take
  // the shared `BACKFILL_ARGS` constant rather than a literal `args: {` block,
  // so they land in `skippedNoArgsBlock` (9→13). Each walks one table by
  // pagination and takes no `orgId` and no document id — there is nothing for a
  // caller to point elsewhere.
  //
  // `migrations.repairSocialContacts` rebuilds `socialContacts` from the event
  // tables. It has a literal args block carrying an optional `orgId`, so it is
  // the one of the five that lands in `analysed` (287→288). It needs no
  // `requireOwnedRow`: it is an internalMutation with no caller-supplied
  // document id, and every row it touches is reached by walking either the
  // whole table or that same `orgId`'s `by_org` index.
  // RECOMPUTE these, never resolve a conflict by taking one side. Both sides of
  // this merge moved the same counters independently — this branch by
  // `migrateConsignedSaleBasis`, main by the five Social Inbox aggregate
  // migrations — so the merged figures are the sum of both movements, not the
  // number either side carried alone. Taking either verbatim would silently
  // un-pin the other side's mutations from the guard.
  // Then 464→466 / 306→308 by the two mutations in `supplierReceivables`, which
  // collect the dealership's agency margin from a supplier the buyer paid
  // directly: `recordReceipt` and `setDisputed`. Both take an `orgId` and a
  // caller-supplied `receivableId`, so both land in `analysed` and are held to
  // the ownership rule.
  //
  // Both satisfy it with the load-and-compare written out inline. It began life
  // behind a `loadOwnedReceivable` helper, which read better and this analyzer
  // could not see through — it flagged `recordReceipt` immediately, which is
  // the guard doing precisely its job.
  // Then 470→472 / 312→314 by the two mutations in `applications` that carry a
  // financed consigned deal's settlement: `setSupplierSettlementRoute`, which
  // records whether the finance company pays the dealership or the supplier,
  // and `confirmSupplierDisbursement`, which records that it paid the supplier.
  // Both take an `orgId` and a caller-supplied `applicationId`, so both land in
  // `analysed` and are held to the ownership rule.
  //
  // Both satisfy it with the load-and-compare written out inline, matching every
  // other handler in that module. `settlesDirectToSupplier` reads the vehicle
  // behind the application, but only after the application itself has been
  // proved to belong to the named org — so the vehicle is reached through an
  // owned row rather than from a caller-supplied id.
  // SCRUM-30 adds a third: `amendSupplierDisbursementAdvice`, which corrects a
  // mistyped settlement advice. Same shape as the two above — `orgId` plus a
  // caller-supplied `applicationId` — so it lands in `analysed` too, and it
  // satisfies the rule the same inline way.
  // Then 473→475 / skippedNoArgsBlock 13→15, `analysed` unchanged at 315, by
  // the two Social Inbox conversation backfills:
  //
  // `backfillInstagramConversations` and `backfillFacebookConversations`
  // materialise `socialConversations` for events that predate the trigger. Both
  // take the shared `CONVERSATION_BACKFILL_ARGS` constant rather than a literal
  // args block, so they land in `skippedNoArgsBlock` — that, and only that, is
  // why they are not analysed.
  //
  // They DO take an `orgId`, and every row they touch is reached through that
  // org's `by_org` index, so the writes are org-derived rather than
  // caller-directed. There is no caller-supplied document id to own-check.
  // Then 475→476 / skippedNoOrgId 145→146, `analysed` unchanged at 315, by
  // `startSocialConversationBackfills`:
  //
  // It is the operator fan-out that starts the two backfills above for every
  // organization, so it deliberately takes no `orgId` — it *enumerates* orgs by
  // paginating the `organizations` table and passes each id to the per-org
  // backfills. There is no caller-supplied org or document id for the guard to
  // own-check, and it is an `internalMutation` with no public entry point.
  //
  // Then 476→477 / skippedNoOrgId 146→147, `analysed` unchanged at 315, by
  // `subscriptions.reconcileExpiredSubscriptions` (SCRUM-145):
  //
  // It is a cross-org sweep that moves subscriptions past their paid period to
  // `expired`, so it deliberately takes no `orgId` — it selects rows by the
  // `by_status_plan_period_end` index rather than from caller input, and
  // patches only rows that range returned. There is no caller-supplied org or document
  // id for the guard to own-check, and it is an `internalMutation` reachable
  // only from the cron, with no public entry point.
  //
  // `accountingOutbox.dispatchAuthorityWorkItem`,
  // `accountingOutbox.performAuthoritySettlement` and
  // `accountingOutbox.observeAuthorityAttempt` (SCRUM-208 c15814/c15825):
  //
  // All three take ONLY a `workId` (plus, for settlement, the execution
  // identity it must validate). That is deliberate and is stronger than taking
  // an `orgId`: the tenant is read from the stored `commitmentAuthorityWork`
  // row and every subsequent read is scoped by it, so there is no
  // caller-supplied organization for a caller to get wrong or to forge. They
  // are `internalMutation`s reachable only from the scheduler — the accounting
  // drain that recorded the work, or the cron dispatcher — with no public entry
  // point.
  //
  // `accountingOutbox.dispatchDueAuthorityWork` (SCRUM-208 c15825):
  //
  // The cron selector, and the one mutation here that is cross-tenant BY
  // DESIGN. It takes no `orgId` because a cron has no tenant: it reads the
  // global `by_status_next_action` range and does nothing but SCHEDULE one
  // per-row mutation each. It performs no writes to tenant data at all — which
  // is also why a poisoned row cannot roll back another dealership's dispatch,
  // the failure mode a throwing call inside a global batch produces.
  //
  // ⚠️ `analysed` is 315 and must never drop silently — a new mutation landing
  // in a skip bucket is only acceptable when the reason is one of the four
  // above, stated per mutation. It fell by one from 316 because
  // `sweepAuthorityWork`, which took an `orgId` and was analysed, was deleted
  // with the drain-riding retry it implemented; the three replacements above
  // are all `workId`-only and the cron selector takes nothing.
  // Then 481→485 / skippedNoOrgId 151→155, `analysed` unchanged at 315, by the
  // four SCRUM-222 outbox posting mutations:
  //
  // `accountingOutbox.dispatchDueOutboxWork`, `accountingOutbox.claimOutboxRow`,
  // `accountingOutbox.postOutboxRow` and `accountingOutbox.observeOutboxAttempt`:
  //
  // The GL half of exactly the split SCRUM-208 made for the authority half
  // above, and they take the same shape for the same reason.
  // `dispatchDueOutboxWork` is the cron selector and has no tenant: it reads the
  // global `by_dispatch_next_action` range and does nothing but SCHEDULE one
  // per-row mutation each, writing no tenant data at all. The other three take
  // only a `rowId` — plus, for the worker, the attempt identity and generation
  // it must validate — which is STRONGER than taking an `orgId`: the tenant is
  // read from the stored `pendingAccountingEvents` row and every subsequent read
  // is scoped by it, so there is no caller-supplied organization for a caller to
  // get wrong or to forge. All four are `internalMutation`s reachable only from
  // the scheduler or the `dispatch-outbox-work` cron, with no public entry point.
  // Then 485→484 / analysed 315→314 (SCRUM-314), by the REMOVAL of
  // `customers.mergeCustomers`. The customer-merge feature was deleted outright
  // rather than fenced: SCRUM-250 existed only because a generic merge loop
  // could raw-reassign `customerId` on receipt-authority rows, and with no loop
  // there is no reachability left to fence. It took an `orgId` and was
  // analysed, so both counts fall by one while the two skip counts hold.
  //
  // ⚠️ Re-pinning is legitimate ONLY for a surface that genuinely changed. This
  // ratchet exists to make a SILENT shrink impossible — a mutation that stops
  // being analysed because it lost its `orgId`, or an analyser that quietly
  // stops seeing a file, must fail here. Lowering the pin to turn a red test
  // green, without a removal in the same commit that explains it, is the exact
  // failure it is built to catch.
  //
  // Then 484→485 / analysed 314→315 (SCRUM-218-C), by the one mutation that
  // slice adds:
  //
  // `collections.applyRetainedCredit` — applies retained customer credit to a
  // receivable. It takes an explicit `orgId` and is therefore ANALYSED rather
  // than skipped, which is the outcome to want: every row it touches (the
  // movement, its retained position, the receivable and the canonical
  // allocation) is re-read and checked against that tenant before any write.
  //
  // Net across the two changes in this lane: 485 → 484 → 485 and 315 → 314 →
  // 315, one mutation removed and one added. The counts returning to their
  // earlier values is a COINCIDENCE of two independent changes, not evidence
  // that nothing moved — which is why both steps are recorded separately above
  // rather than being netted into a single "unchanged" note. These numbers were
  // MEASURED after both changes, not arithmetic from the artifact's own pin.
  //
  // ─── RC INTEGRATION (SCRUM-313): the Playwright lane merged in here ───
  //
  // The two reasons below arrived from the OTHER side of this merge, on
  // protected main `17fb50e4e` (PR #300 / SCRUM-143). Their reasoning is kept
  // verbatim in substance; only the numbers are restated, because the two lanes
  // moved the same counters independently and main's "151 to 153" was measured
  // against a tree that had none of the Accounting changes above.
  //
  // `e2eBootstrap.markPreviewDeployment` / `.bootstrapE2EOrganization`
  // (SCRUM-143) — the fifth stated reason, and the two mutations that take
  // `skippedNoOrgId` from 155 to 157 in the COMBINED tree (they took it from
  // 151 to 153 on main, where the Accounting slices were absent):
  //
  // Neither takes an `orgId` because on the deployment they are allowed to run
  // on there is no tenant to name. `markPreviewDeployment` refuses unless the
  // deployment holds NO organization, membership or user at all;
  // `bootstrapE2EOrganization` creates the single organization it then works
  // inside and refuses to proceed beside one it did not create. So there is no
  // caller-supplied organization for a caller to get wrong or to forge, and the
  // ids they do write are ones the same transaction just minted. Both are
  // `internalMutation`s with no public entry point, reachable only through an
  // admin/deploy key.
  //
  // ⚠️ THE COMBINED PINS BELOW WERE RE-MEASURED ON THE MERGED TREE, not derived
  // by adding main's delta to the RC's. Arithmetic would have produced the same
  // four numbers here, which is exactly why it is not evidence: it would equally
  // have "confirmed" a count that silently lost a mutation on one side of the
  // merge. The ratchet's whole purpose is to make a silent shrink impossible, so
  // an integration re-measures rather than reconciles on paper.
  //
  // `financingEconomics.resolveAppraisalGap` (SCRUM-83) — 487 → 488 total,
  // 315 → 316 analysed. It takes `orgId` AND a caller-supplied
  // `applicationId`, and reads the row through `requireOwnedRow` after
  // `requireTenantAuth`, which is exactly the shape this guard exists to
  // enforce; the analyser found it and counted it in the analysed set. The
  // skipped counts are unchanged. Pinned FROM THE ANALYSER'S OUTPUT on this
  // tree, not by adding one to the previous line.
  //
  // `financeDealCosts.recordTemplateFeeActual` (SCRUM-215 handover costs,
  // PR #303) — 488 → 489 total, 316 → 317 analysed. Same shape: `orgId` plus a
  // caller-supplied `applicationId`, read through `requireOwnedRow` after
  // `requireTenantAuth`; the analyser found it and counted it in the analysed
  // set. Skipped counts unchanged. Re-measured FROM THE ANALYSER on this tree
  // ({"totalMutations":489,"analysed":317,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  //
  // `financeDealCosts.adoptCompanyFeeTemplates` (Unified Deal completeness:
  // adopting a company's since-configured fee templates onto a deal frozen
  // without any) — 489 → 490 total, 317 → 318 analysed. Same shape again:
  // `orgId` plus a caller-supplied `applicationId`, read through
  // `requireOwnedRow` after `requireOwner`. Skipped counts unchanged.
  // Re-measured FROM THE ANALYSER on this tree
  // ({"totalMutations":490,"analysed":318,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  //
  // `applications.repairQuoteEconomicsLineage` (TASK-DEAL-01) plus
  // `financeDealCosts.planCustodyHandler`, `financeDealCosts.setFeeCustody`, and
  // `financeDealCosts.migrateLegacyCustodyToLedger` (AF-80 employee cash custody accounting).
  // Total: 494 totalMutations, 322 analysed.
  //
  // `financingEconomics.applyQuoteFirstPayment` (SCRUM-373 D2) — 495 → 496 total,
  // 323 → 324 analysed. `orgId` plus a caller-supplied `applicationId`, read
  // through `requireOwnedRow` after `requireTenantAuth`. Skipped counts unchanged.
  //
  // `supplierCostRecoveries.recordReceipt` and `reverseReceipt` (SCRUM-389
  // supplier cost bearer) — 496 → 498 total, 324 → 326 analysed. Same shape:
  // `orgId` plus a caller-supplied recovery/receipt id, each read through
  // `requireOwnedRow` after `requireTenantAuth`. Skipped counts unchanged.
  //
  // `migrateRoles.prepareSplitDealAuthorities` (SCRUM-413 PR-A) — 498 → 499
  // total, `analysed` 326 → 327, skippedNoOrgId unchanged at 157: the
  // analyser enters it because `acknowledgedLosses` entries carry an
  // `orgId`, and reports no unguarded write in it. It is an
  // operator-run internalMutation that walks every `roles` row to add the two
  // split deal permissions, so it deliberately takes no top-level `orgId`.
  // Its only caller-supplied ids are the owner's `acknowledgedLosses`
  // (roleId + orgId), used read-only to match the report and never written
  // through; an entry whose orgId is not the role's own stays stale. No
  // public entry point.
  // Re-measured FROM THE ANALYSER on this tree
  // ({"totalMutations":499,"analysed":327,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  //
  // `financeDealCosts.classifyDealAccounting` DELETED (SCRUM-407: the manual
  // classification stamp is retired; readiness is automatic) — one mutation
  // fewer: 499 → 498 total, 327 → 326 analysed. Skipped counts unchanged.
  // Re-measured FROM THE ANALYSER after merging main (SCRUM-413 PR-A) into
  // SCRUM-407 ({"totalMutations":498,"analysed":326,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  //
  // `documents.ensureApplicationDocument` (SCRUM-421: a required rule added
  // after the application exists gets its per-deal row on first use) — 498 →
  // 499 total, 326 → 327 analysed. `orgId` plus a caller-supplied
  // `applicationId` and `ruleId`, each read and matched to `args.orgId` after
  // `requireTenantAuth` before the insert; the analyser reports no unguarded
  // write for it. Skipped counts unchanged. Re-measured FROM THE ANALYSER after
  // merging main and SCRUM-407 into SCRUM-417
  // ({"totalMutations":499,"analysed":327,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  // SCRUM-444: `depositRequests.request/confirm/reject/withdraw` - 499 -> 503 total,
  // 327 -> 331 analysed. Each takes `orgId` plus caller ids read through an
  // owned-row check after `requireTenantAuth`. Skipped counts unchanged.
  //
  // `financeDealCosts.recordDirectFeePayment` (SCRUM-443) — 503 → 504 total, 331 → 332
  // analysed. `orgId` plus a caller-supplied `feeId`, read through `requireOwnedRow` after
  // `requireTenantAuth`; the analyser reports no unguarded write. Skipped counts unchanged.
  // Re-measured FROM THE ANALYSER after merging SCRUM-444
  // ({"totalMutations":504,"analysed":332,"skippedNoArgsBlock":15,"skippedNoOrgId":157}).
  // `applications.correctExpectedPayment` and `applications.attestChequeFace` (SCRUM-447) —
  // 504 → 506 total, 332 → 334 analysed. Both take `orgId`, read the row through an
  // org-checked `ctx.db.get` after `requireTenantAuth(MANAGE_FINANCE)`; the analyser reports
  // no unguarded write. Skipped counts unchanged.
  //
  // `financeCompanyForward.recordFinanceCompanyForward/reverseFinanceCompanyForward/
  // reportFinanceCompanyForwardReturned` (SCRUM-435) - 504 -> 507 total, 332 -> 335
  // analysed. Each takes `orgId` plus a caller-supplied application (and forward) id read
  // through `requireOwnedRow` after `requireTenantAuth`. Skipped counts unchanged.
  // Merge of origin/main into SCRUM-447: 504 + 2 (SCRUM-447) + 3 (SCRUM-435) = 509 total, 332 + 5 = 337 analysed.
  //
  // `financingEconomics.recordManualFinanceApproval` (SCRUM-27), on top of main's 509/337 - 509 -> 510 total,
  // 337 -> 338 analysed. `orgId` plus a caller-supplied `applicationId` read through
  // `requireOwnedRow` after `requireTenantAuth`; the unguarded-write audit stays empty.
  // SCRUM-239: + applications.returnFinanceDisbursementCheque - 510 -> 511 total, 338 -> 339 analysed (orgId + tenant-checked ids; unguarded-write audit stays empty).
  // SCRUM-571 D-8: + paymentIntents.resolveUnmatchedProviderFunds - 511 -> 512 total, 339 -> 340 analysed
  // (orgId + MANAGE_FINANCE; the held row is read and its orgId compared to the caller's before the patch).
  // SCRUM-571 D-22: + paymentIntents.linkHeldCaptureToIntent - 512 -> 513 total, 340 -> 341 analysed
  // (orgId + MANAGE_FINANCE; the held row and the intent are both read and org-compared before the patch).
  // SCRUM-413 PR-B /simplify: `migrateRoles.prepareSplitDealAuthorities` is now an internalQuery (it only
  // reads) - 513 -> 512 total, 341 -> 340 analysed. Re-measured FROM THE ANALYSER on this tree.
  // Skipped counts unchanged.
  // SCRUM-693: + dealUnwind.startDealUnwind/recordDealUnwindForwardReturn/finishDealUnwind/abandonDealUnwind (+4);
  // SCRUM-690: + financeDealCosts.recordExecutionFeeActual / bindExecutionFeeLine / unbindExecutionFeeLine (+3).
  // 512 -> 519 total, 340 -> 347 analysed. Each takes `orgId` and reads through an org-checked load after
  // `requireTenantAuth` before any write; the unguarded-write audit stays empty. Skipped counts unchanged.
  // SCRUM-768: + e2eBootstrap.setHuntSeatRole - 519 -> 520 total, 157 -> 158 skippedNoOrgId (re-measured FROM
  // THE ANALYSER). An internalMutation with no public entry point and no `orgId` arg: its organization is the
  // preview marker's `orgId`, and it patches only rows it looked up itself (role, membership).
  // SCRUM-724: + retainedCreditRefunds.cancelRetainedCreditRefund (+1) - 526 -> 527 total, 353 -> 354 analysed
  // (re-measured FROM THE ANALYSER). It takes `orgId`, runs requireTenantAuth(MANAGE_FINANCE) and loads and
  // org-compares the request (ctx.db.get + orgId check) before its only patch; the unguarded-write audit stays empty.
  // SCRUM-825: + support.setThreadCategory (+1) - 527 -> 528 total, 158 -> 159 skippedNoOrgId, `analysed`
  // unchanged at 354 (re-measured FROM THE ANALYSER). A super-admin-only mutation (requireSuperAdmin) with
  // no `orgId` arg that patches the PLATFORM `supportThreads` table (not tenant data); the unguarded-write
  // audit stays empty.
  // SCRUM-766 PR-B: + customerFinanceCompanyPayments.confirmPayment/voidPayment (+2) - 528 -> 530 total,
  // 354 -> 356 analysed (re-measured FROM THE ANALYSER). Each takes `orgId`, runs requireTenantAuth and reads
  // the application and (for void) the evidence row through requireOwnedRow before its only write.
  // SCRUM-807: + accountingOutbox.wakePeriodHeldRows (+1) - 530 -> 531 total, 356 -> 357 analysed (re-measured
  // FROM THE ANALYSER). An internalMutation that takes `orgId`; it reads only through the `by_org_hold_date`
  // index with `orgId` as its first equality and patches only the rows that read returned (no caller-supplied
  // document id), so the unguarded-write audit stays empty.
  // SCRUM-807: - adminSystem.pruneOperationalLogs (-1) - 530 -> 529 total, 159 -> 158 skippedNoOrgId, `analysed`
  // unchanged at 356 (re-measured FROM THE ANALYSER). The removed internalMutation had no `orgId` and deleted
  // deployment-global diagnostics; operational records are now never deleted.
  // The two SCRUM-807 changes are independent; with both applied: 529 + 1 = 530 total, 356 + 1 = 357 analysed.
  // SCRUM-807: deliverTaskAlarmToManagers is one retained internal mutation keyed by deliveryId, not orgId. Re-measured from the analyser after merging main: 534 total.
  // SCRUM-807 (#608): the collections reminder child adds one orgId mutation - 535 total, 361 analysed.
  // SCRUM-54: bankBalanceBackfill.runPage is one additional org-scoped internal
  // mutation; it reads the mapped account and bounded journal page by org - 536 total, 362 analysed.
  // Weekly Workpool (#610) adds six internal mutations keyed by run/delivery IDs, not orgId:
  // sendWeeklyProofReports, produceWeeklyDeliveries, freezeWeeklyDelivery, beginWeeklySend,
  // recordWeeklySendOutcome and cancelWeeklyRun. Measured from the analyser: +6 total and skippedNoOrgId.
  // SCRUM-807: + dashboardExpenseSummary.{begin,blockForImport,buildPage} (+3). All three take `orgId` and
  // write only that org's summary rows, found by index - 545 total, 365 analysed.
  // SCRUM-778: + orgSettings.setCommissionMode (+1). Takes `orgId`, owner-only via `requireOwner`, and patches only
  // the settings row it looked up by that org's `by_org` index (or inserts one for that org); the unguarded-write
  // audit stays empty.
  // Deal commission lines: + dealCommissions.{addLine,removeLine} (+2 total, +2 analysed). Both take `orgId`;
  // addLine checks the sale and employee membership in that org, removeLine loads the line and refuses another org's.
  // Combined: 545 -> 548 total, 365 -> 368 analysed (re-measured FROM THE ANALYSER).
  // Pilot role audit: + e2eBootstrap.isolateHuntApprover (private preview fixture).
  // It takes Clerk seat ids, validates the preview and exact seeded memberships,
  // and derives its organization internally. No caller-supplied orgId is added.
  // Measured census: +1 total and skippedNoOrgId; all 368 orgId handlers remain analysed.
  // SCRUM-858: openingManagementSettlement.{draft,approve,reject} add three
  // orgId handlers. Actual whole-tree census: 549 -> 552 total, 368 -> 371
  // analysed; skipped counts unchanged. Draft proves its opening through
  // requireManagementOpening/requireOwnedRow; approve/reject own the plan.
  // SCRUM-762 cleanup rehearsal: +prepareOpeningCleanupFixture, one internal org-scoped mutation.
  // Its three caller-ID validators are explicit; the private Preview/QA scope guard uses
  // requireOwnedRow for the optional deletion request, and source rows are derived by org.
  // Actual analyser measurement: +1 total, +1 analysed; all skipped counts unchanged.
  // SCRUM-711 observation adapter: +1 total and analysed. Both draft routes retain
  // explicit native orgId declarations; legacy also exposes its caller-supplied opening id.
  // Source-driven handler controls and an unchecked-patch mutant above prove the
  // shared validator spreads do not silently withdraw either coverage property.
  // SCRUM-868 S1 supplier master: +8 total (create, update, deactivate, reactivate, addAlias,
  // retireAlias, internal initialiseRegistry, internal backfillRegistry), +7 analysed (all but
  // the org-less backfill), +1 skippedNoOrgId (backfillRegistry paginates every organization).
  // Every caller-supplied supplier or alias id goes through requireOwnedRow.
  // SCRUM-782: recoverPeriodHeldSupplierVat is an internal deployment-wide
  // migration with no orgId argument. Re-measured at 23fb6282 and round 3:
  // +1 total and skippedNoOrgId; analysed tenant handlers remain 380.
  // SCRUM-869 S8 supplier due alerts (convex/supplierDueAlerts.ts): +2 total, +1 analysed, +1
  // skippedNoOrgId. Re-measured FROM THE ANALYSER (563/380/15/168 -> 565/381/15/169).
  // processOrgSupplierDueAlerts is an internal per-organisation worker with a v.id("organizations")
  // orgId, so it is analysed; it takes no caller-supplied row id, only inserts notification and
  // idempotency rows scoped to that orgId, and derives recipients from memberships by_org with a
  // role.orgId check. processSupplierDueAlerts is the org-less internal dispatcher that paginates
  // every organization and hands each org id to the worker, so it counts as skippedNoOrgId.
  // SCRUM-869 round 3 failure signal: +recordSupplierDueAlertFailure, one internal mutation with a
  // v.id("organizations") orgId: +1 total, +1 analysed, skipped counts unchanged. Re-measured FROM THE
  // ANALYSER (565/381/15/169 -> 566/382/15/169). It writes one cronHeartbeats row named for that org
  // and takes no caller-supplied row id. The worker mutation keeps a native orgId declaration (the
  // shared remainder of its args is spread) so the analyser still covers it: sharing the whole args
  // object would have moved it to skippedNoArgsBlock, a silent loss of coverage.
  // SCRUM-868 P3 supplier identity repair: +supplierIdentityRepair:repairPage, one internal mutation
  // with a v.id("organizations") orgId: +1 total, +1 analysed, skipped counts unchanged. Re-measured
  // FROM THE ANALYSER (566/382/15/169 -> 567/383/15/169). It takes no caller-supplied row id (only a
  // pagination cursor) and reads every row it patches through a by_org index on that orgId.
  // SCRUM-886 round 13: +migrateRoles:backfillAccountantCostPriceAccess, one internal mutation (called page by page by the Deploy production rollout step, SCRUM-896)
  // that pages through ALL roles with a cursor and takes no orgId, like the other migrateRoles backfills: +1 total, +1 skippedNoOrgId,
  // other counts unchanged. Re-measured FROM THE ANALYSER (567/383/15/169 -> 568/383/15/170). It writes only the `permissions` of a
  // role row it has just read in the same page, and only for a non-deleted role whose normalized name is ACCOUNTANT.
  // SCRUM-908: +backfillAccountantCommissionsAccess, the same org-less internal page contract and exact predicate.
  // Measured by this analyser: 568/383/15/170 -> 569/383/15/171. It patches only a role read from that page.
  // SCRUM-808: +dealNumberBackfill:runPage, one internal mutation (called page by page by the Deploy production rollout, phase 2g after merging SCRUM-907)
  // that walks the unnumbered rows of sales and financeApplications and takes no orgId: +1 total, +1 skippedNoOrgId, other counts
  // unchanged. Re-measured FROM THE ANALYSER (568/383/15/170 -> 569/383/15/171). It takes no caller-supplied org or row id: it patches
  // only the deal rows it has just read in the same page, and the organization of each counter it advances is that stored row's orgId.
  // The public doors that now allocate a number (insertSaleRecord's callers and applications.createFromQuote) already derive the
  // org through requireTenantAuth and are counted as analysed already.
  test("the analysed surface matches the pinned counts", () => {
    // SCRUM-907 adds vehicles.backfillSourcedCostMirror (one internal, global cursor walk, no caller-supplied org/document id: total +1, no-org +1),
    // merged with SCRUM-908 and SCRUM-808 (#773), each one more org-less backfill; re-measured FROM THE ANALYSER at the merges: 570/383/15/172, then 571/383/15/173.
    // SCRUM-850 adds three explicit org/document-id commands. All three are
    // analysed and call requireOwnedRow; neither skipped population grows.
    // SCRUM-949 adds two internal maintenance mutations: the resumable
    // bootstrap has no org arg; deleted-org cleanup is org-scoped and takes
    // no caller-supplied document id. No public permission surface is added.
    // Round 5 adds drive/applyChange/membershipPage/repairScopePage, all internal
    // and without an orgId argument. The analysed orgId population stays 387.
    // 2026-11-13 SCRUM-949 round 7b: re-measured FROM THE ANALYSER:
    // 580/387/15/178 -> 582/387/15/180 (+2 total, +2 skippedNoOrgId).
    // socialOwnNumberMigration.adoptLegacyRepairsPage and .restartBlockedRepairs are internalMutation({ args: {} }): no caller-supplied org or row id.
    // Both patch only socialOwnNumberRepairs rows just read through a bounded index page (32); adoption also writes the single migration:v1 state row.
    // The analysed population remains 387. No public permission door is added.
    // SCRUM-956 adds five, SCRUM-455 two, and SCRUM-961 three tenant-scoped commands.
    // Measured from the merged source: all ten additions are analyzed.
    // SCRUM-635 adds confirmFirstPayment and voidFirstPayment. Both take an org
    // and verify ownership of caller-supplied IDs. Both are analyzed.
    // Receipt indexing adds one internal page mutation with no caller-supplied org.
    // SCRUM-966 adds request, approve, and withdraw in firstPaymentEvidenceCorrections.
    // Lender and buyer/vehicle corrections each add three analyzed org-scoped mutations.
    // The pre-handover identity correction checks both caller-supplied rows and adds one analysed mutation.
    // SCRUM-980 adds one analysed org AI mutation and three platform-level super-admin mutations with no org or row ID.
    // SCRUM-987 adds one internal correction whose fixed org is not caller-supplied (+1 skippedNoOrgId).
    // SCRUM-992 adds two analysed bank transfer mutations; SCRUM-968 adds analysed collections.releaseSaleInvoiceReceipt. Neither skipped count increases. SCRUM-1012 adds analysed bankAccounts.postLateOpeningBalance.
    // The AI draft writer adds three in convex/aiDrafts.ts: public requestDraft takes an orgId and checks EDIT_LEADS (analysed, +1); the internal
    // completeDraft (a draft id and an outcome) and expireDraft (a draft id) take no org id and write only while that row is pending (+2 skippedNoOrgId). Re-measured from the analyser: 613/413/15/185 -> 616/414/15/187; re-derived after merging main 3d2735d45 (SCRUM-1012 adds one analysed mutation) -> 617/415/15/187. SCRUM-961 adds three analysed mutations in convex/openingPrepaidReclassification.ts (request, approve, dismiss; each takes an orgId and checks the owned row) -> 620/418/15/187.
    // The existing saveManualReply mutations in instagramEngagement and facebookEngagement also patch the linked aiDrafts row (sentAt, link cleared) after checking the draft belongs to the same org, customer and platform; they were already counted, so the totals do not move. SCRUM-1039 adds three in convex/aiAssistant.ts (requestExpenseProposal analysed +1; completeExpenseProposal and expireExpenseProposal take no org id, +2 skippedNoOrgId): 620/418/15/187 -> 623/419/15/189. SCRUM-997 adds three analysed mutations in convex/openingPreSystemRecognition.ts (requestRecognition, dismissRecognition, approveRecognition; each takes an orgId; requestRecognition inserts under the authenticated organisation, the other two read the row through requireOwnedRow) -> 626/422/15/189. SCRUM-1019 (2026-11-29) adds applyScrum1019 (one internal mutation that takes no org id: the organization is pinned in code and the actor is re-proven as an owner of it) -> 627/422/15/190. SCRUM-997 PR B replaces the internal approval with the public approveRecognition and adds requestUndo, approveUndo and dismissUndo in convex/openingPreSystemUndo.ts, each with a literal orgId argument, requireTenantAuth and requireOwnedRow (three more analysed) -> 630/425/15/190. SCRUM-1054 adds three analysed mutations (request, dismiss, approve in convex/openingExpenseToPrepaid.ts) -> 633/428/15/190. SCRUM-1057 stage B adds three analysed mutations in convex/manualJournalReversal.ts (request, approve, dismiss; each takes an orgId and checks the owned row) -> 636/431/15/190 (re-measured from the analyser after merging origin/main ef0aae0e7). SCRUM-1019 (2026-11-30) adds applyScrum1019OpeningClaim in convex/scrum1019OpeningClaimCorrection.ts (one internal mutation that takes no org id: the organization is pinned in code and the actor is re-proven as an owner of it; its read-only twin is an internalQuery): 636/431/15/190 + 1 -> 637/431/15/191. SCRUM-968 PR 1 adds three analysed mutations in convex/cashSaleBalanceApprovals.ts (request, decide, cancel; each takes an orgId, and decide and cancel read the approval and the application through requireOwnedRow; request reads the application through requireOwnedRow) -> 640/434/15/191. SCRUM-968 PR 2 adds one analysed mutation, collections.voidSaleInvoiceReceipt (it takes an orgId and reads the sale and the payment through requireOwnedRow) -> 641/435/15/191. 1083 adds applyScrum1083 in convex/scrum1083NovemberClose.ts (one internal mutation that takes no org id: the organization is pinned in code and the actor is re-proven as the pinned owner): 640/434/15/191 + 1 -> 641/434/15/192; merged with SCRUM-968 PR 2 (one more analysed) -> 642/435/15/192. SCRUM-1082 adds applyScrum1082 in convex/scrum1082EstarRetire.ts (one internal mutation that takes no org id: the organization is pinned in code and the actor is re-proven as the pinned owner): 642/435/15/192 + 1 -> 643/435/15/193. SCRUM-1068 adds three analysed mutations in convex/financeCompanyForwardSetOff.ts (request, approve, cancel; each takes an orgId, requireTenantAuth, and approve and cancel read the request through requireOwnedRow) -> 646/438/15/193.
    // SCRUM-1170 adds a case-specific mutation with no caller org or row IDs. The server-configured tenant is checked by requireOwner and its pinned rows by requireOwnedRow.
    expect(summarizeCoverage(CONVEX_ROOT)).toEqual({
      totalMutations: 647,
      analysed: 438,
      skippedNoArgsBlock: 15,
      skippedNoOrgId: 194,
    });
  });
});

describe("convex backend has no unguarded cross-tenant writes", () => {
  test("every mutation that takes an orgId proves ownership before writing a caller-supplied id", () => {
    const found = auditConvexBackend(CONVEX_ROOT);

    // Intentionally no allowlist. If this fails, the fix is to add the
    // ownership check — `requireOwnedRow(ctx, args.orgId, "<table>", <id>)` —
    // not to widen the analyzer. If a site is genuinely cross-tenant by design,
    // it belongs behind `requireSuperAdmin`, which the analyzer already accepts.
    const report = found
      .map((f) => `  ${f.file} · ${f.kind} ${f.functionName} → ${f.writes.join(", ")}`)
      .join("\n");
    expect(found, `Unguarded cross-tenant writes:\n${report}`).toEqual([]);
  });
});
