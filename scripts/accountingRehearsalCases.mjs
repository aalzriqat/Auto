import { runOpeningRehearsalCases } from "./accountingOpeningRehearsal.mjs";
import { SUPPLIER_RECOVERABLES_RECON_FAMILY_WARNING } from "../convex/utils/closeWarnings.ts";
/**
 * The rehearsal's cases, driven ONLY through the real public API of a live
 * preview deployment as two genuine Clerk-authenticated users.
 *
 * Kept apart from `accountingPreviewRehearsal.mjs` so that file stays about
 * targeting, refusal and evidence, and this one stays about economics.
 *
 * Two rules hold throughout:
 *
 *   1. **HTTP success is never the proof.** Every case reads the economic state
 *      back — released amount, `releaseCount`, canonical payments, ledger
 *      effects, remaining balance — and asserts on that. A mutation that returns
 *      200 and moves the wrong money is the failure being hunted, so a green
 *      response is only ever the start of a case, never its conclusion.
 *
 *   2. **Interleavings are prepared through supported operations.** No fixture
 *      is forced into place by writing rows directly. A state reached by
 *      bypassing the behaviour under test proves nothing about that behaviour.
 */

// The trusted controller refuses an otherwise green cloud result if any
// registered scenario vanished. Keep this list with the case implementation,
// not in a separate release registry. The harness test compares it with the
// executed IDs, and the real-preview validator uses the same list.
export const REQUIRED_REHEARSAL_CASE_IDS = Object.freeze([
  "A1", "A2", "D1", "D2", "D3", "D4", "C1", "C2", "UNAUTH", "TEN", "A3",
  "B1", "B2", "RT1", "RT2", "RC1", "RV1", "SR1", "M486C1", "M486C2", "M486C3", "M486C4", "M486C5", "FD1", "FD2", "S853", "S811", "S858-OPENING", "S858-CONTAINMENT", "P1", "SETUP", "S858-CLEANUP-HISTORY", "S858-CLEANUP-SPLIT", "U-RET", "CC-CASH", "SUP-PAY", "SUP-MARGIN", "SUP-RECOVERY", "SUP-REFUSALS",
]);

function fail(message) {
  throw new Error(message);
}

function expectEqual(actual, expected, what) {
  if (actual !== expected) fail(`${what}: expected ${expected}, got ${actual}`);
}

function expectRefusal(result, code, what, message) {
  if (result?.ok !== false || result.errorCode !== code ||
      (message !== undefined && !String(result.error).includes(message))) fail(what);
}

const uuid = () => globalThis.crypto.randomUUID();

const VEHICLE_CREATE_RATE_LIMIT =
  /^vehicles:create failed: Rate limit exceeded\. Try again in (\d+(?:\.\d+)?)s$/;

export async function createVehicleForRehearsal(
  ownerMust,
  args,
  {
    maxAttempts = 3,
    maxRetryWaitMs = 2_100,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await ownerMust("mutation", "vehicles:create", args);
    } catch (error) {
      const message = String(error?.message ?? error);
      const match = VEHICLE_CREATE_RATE_LIMIT.exec(message);
      if (match === null || attempt === maxAttempts) throw error;

      const retrySeconds = Number(match[1]);
      if (!Number.isFinite(retrySeconds) || retrySeconds < 0) throw error;

      const delayMs = Math.max(Math.ceil(retrySeconds * 1000) + 100, 100);
      // Never retry before the product's own limiter says the interval ended.
      // If honoring that interval would exceed this fixture helper's bounded
      // wait budget, surface the original refusal instead of retrying early.
      if (delayMs > maxRetryWaitMs) throw error;
      await sleep(delayMs);
    }
  }

  throw new Error("unreachable vehicle rehearsal retry state");
}

/**
 * A deposit whose free part is only PART of the row.
 *
 * 5,000 taken against a two-car deal, 3,000 of it committed to those cars, so
 * 2,000 is free to pay out NOW and the rest becomes free only when a car falls
 * away. This shape is what makes a second GENUINE payout of one deposit possible
 * at all — a fully free deposit closes on its first release — and a second
 * genuine payout is precisely what the generation-aware identity has to stay
 * distinguishable from a retry.
 */
async function makePartiallyCommittedDeposit({ orgId, ownerMust, label }) {
  const stamp = Date.now().toString(36);
  const customerId = await ownerMust("mutation", "customers:create", {
    orgId,
    firstName: "Rehearsal",
    lastName: `${label}-${stamp}`,
  });

  const vehicle = async (suffix, vin) =>
    createVehicleForRehearsal(ownerMust, {
      orgId,
      vin,
      make: "Toyota",
      model: `Camry-${suffix}`,
      year: 2022,
      mileage: 800,
      color: "Blue",
      fuelType: "Gasoline",
      transmission: "Automatic",
      sellingPrice: suffix === "a" ? 22000 : 18000,
      // STOCK, not "OWNED". The first cloud run rejected every fixture on this
      // exact value: the validator is `v.union(v.literal("STOCK"),
      // v.literal("SOURCED"))`, and SOURCED vehicles are consignment (ACC-1) —
      // they never capitalize into inventory, so they are the wrong shape for a
      // deposit-release rehearsal.
      sourceType: "STOCK",
      // ⚠️ REQUIRED even though the Convex arg validator declares it
      // `v.optional(vehicleStatus)`. The cloud run refused every fixture with
      // "Validation failed: status: Required" — the ARG VALIDATOR IS NOT THE
      // LAST WORD here, a zod schema runs after it and demands this field. It is
      // a documented trap in this repository and it still caught me, because a
      // reader of `convex/vehicles.ts` alone would conclude the field is
      // optional. `convex-test` never surfaced it.
      status: "AVAILABLE",
      purchasePrice: 15000,
      purchasePaymentMethod: "CASH",
      idempotencyKey: `rehearsal-vehicle-${label}-${suffix}-${stamp}`,
    });

  // VINs must be unique per org and carry no I/O/Q, so they are minted from the
  // run stamp rather than hardcoded — two rehearsal runs against one preview
  // must not collide on a uniqueness barrier that is not what is under test.
  const base = stamp.replace(/[ioq]/g, "z").toUpperCase().padEnd(8, "0").slice(0, 8);
  const vehicleA = await vehicle("a", `RHS${base}${label.toUpperCase().slice(0, 1)}A`.slice(0, 17));
  const vehicleB = await vehicle("b", `RHS${base}${label.toUpperCase().slice(0, 1)}B`.slice(0, 17));

  const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
    orgId,
    customerId,
    vehicleId: vehicleA,
    vehicleItems: [
      { vehicleId: vehicleA, unitPrice: 22000 },
      { vehicleId: vehicleB, unitPrice: 18000 },
    ],
    mode: "CASH",
    vehiclePrice: 40000,
    downPayment: 0,
    termMonths: 0,
  });

  const depositId = await ownerMust("mutation", "deposits:create", {
    orgId,
    quoteId,
    amount: 5000,
    method: "CASH",
    idempotencyKey: `rehearsal-deposit-${label}-${stamp}`,
  });

  await ownerMust("mutation", "deposits:allocateToVehicles", {
    orgId,
    quoteId,
    allocations: [
      { vehicleId: vehicleA, amount: 2000 },
      { vehicleId: vehicleB, amount: 1000 },
    ],
  });

  return { customerId, vehicleA, vehicleB, quoteId, depositId };
}

/** Reads a deposit back through the public API — never by touching rows. */
async function readDeposit({ orgId, vehicleId, depositId, ownerMust }) {
  const rows = await ownerMust("query", "deposits:listByVehicle", { orgId, vehicleId });
  const row = rows.find((r) => r._id === depositId);
  if (!row) fail(`deposit ${depositId} was not returned by deposits:listByVehicle`);
  return row;
}

async function customerEligibilityStatusFor({ orgId, ownerMust }) {
  // Configured financing requires explicit eligibility evidence. Exercise the
  // public settings path and read the seeded row back; never fabricate an id.
  await ownerMust("mutation", "orgCustomerStatuses:seed", { orgId });
  const statuses = await ownerMust("query", "orgCustomerStatuses:list", { orgId });
  const active = (statuses ?? []).find((status) => status.isActive);
  if (!active) fail("no active customer eligibility status exists after seeding");
  return active._id;
}

/**
 * Brings the fresh organization to the state a real dealership starts in:
 * a chart of accounts and an OPEN period.
 *
 * The E2E bootstrap seats people and roles; it deliberately does not open books.
 * Without these two calls the first cloud run had no 2110 and no open period, so
 * every posting below would have been HELD — and a rehearsal whose postings are
 * all held proves nothing while looking busy.
 *
 * Both are driven through the real public mutations, and both are tolerated if
 * they already exist: a re-run against a surviving preview must not fail on
 * "already initialized", and the ASSERTIONS about chart and period live in A1
 * and A2, where they belong. Setup that quietly doubles as an assertion is how
 * a rehearsal ends up proving its own setup.
 */
async function openTheBooks({ orgId, ownerCall }) {
  const notes = {};
  const chart = await ownerCall("mutation", "chartOfAccounts:initialize", { orgId });
  notes.chart = chart.ok ? "initialized" : `already present or refused: ${chart.error.slice(0, 120)}`;

  const now = new Date();
  const fiscalYear = now.getUTCFullYear();
  const period = await ownerCall("mutation", "accountingPeriods:create", {
    orgId,
    fiscalYear,
    periodNumber: now.getUTCMonth() + 1,
    startDate: Date.UTC(fiscalYear, now.getUTCMonth(), 1),
    endDate: Date.UTC(fiscalYear, now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
    openImmediately: true,
  });
  notes.period = period.ok ? "created and opened" : `already present or refused: ${period.error.slice(0, 120)}`;
  return { notes, openedAt: now.getTime() };
}

/** Keep a backdated direct payment inside the UTC month this rehearsal opens. */
export function fd1DirectPaymentTime(nowMs) {
  const now = new Date(nowMs);
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return Math.max(nowMs - 60_000, monthStart);
}

let unproven = (reason) => {
  throw new Error(`UNPROVEN (no recorder bound): ${reason}`);
};

/**
 * SCRUM-834 bridge: `reconcileDealFee` is moving from `{ orgId, feeId, notes }`
 * to a contract that also requires `expectedActualAmountMinor` and
 * `expectedActualEvidenceRevision`. This script runs from `main` against the
 * candidate backend, so it must work against both.
 *
 * The new contract is tried first. The legacy contract is retried ONLY when the
 * refusal is Convex's argument validator rejecting an extra field that is one
 * of those two names and nothing else. A validator rejects before the handler
 * runs, so the retry cannot double-apply. Every other refusal -- a stale
 * amount or revision, a missing field, auth, a business rule -- is returned
 * unchanged for the caller to treat as a failure.
 */
const RECONCILE_BRIDGE_FIELDS = new Set(["expectedActualAmountMinor", "expectedActualEvidenceRevision"]);

export function isReconcileLegacyContractRefusal(error) {
  const text = String(error ?? "");
  if (!/ArgumentValidationError/i.test(text)) return false;
  const extras = [...text.matchAll(/extra field `([^`]+)`/g)].map((m) => m[1]);
  return extras.length > 0 && extras.every((name) => RECONCILE_BRIDGE_FIELDS.has(name));
}

export async function reconcileDealFeeCompat(call, { orgId, applicationId, feeId, notes, expectedActualAmountMinor }) {
  const costs = await call("query", "financeDealCosts:listDealCosts", { orgId, applicationId });
  if (!costs.ok) return costs;
  const fee = (costs.value?.fees ?? []).find((f) => String(f._id) === String(feeId));
  const next = { orgId, feeId, notes, expectedActualAmountMinor };
  if (fee?.actualEvidenceRevision !== undefined) {
    next.expectedActualEvidenceRevision = fee.actualEvidenceRevision;
  }
  const attempt = await call("mutation", "financeDealCosts:reconcileDealFee", next);
  if (attempt.ok || !isReconcileLegacyContractRefusal(attempt.error)) return attempt;
  return call("mutation", "financeDealCosts:reconcileDealFee", { orgId, feeId, notes });
}

/**
 * Whether the tested source's `applications:confirmDisbursement` args declare a
 * `bankAccountId`. Pure text analysis of the candidate's source as DATA; it never
 * imports or runs it. Returns undefined when the command block cannot be found, so
 * the caller treats "unknown" as UNPROVEN rather than as "legacy".
 */
export function candidateCommandNamesBank(source, command) {
  if (typeof source !== "string") return undefined;
  const at = source.indexOf(`export const ${command} = mutation({`);
  if (at < 0) return undefined;
  // Bound everything to the target declaration so shared args (`args: sharedArgs`) can
  // never borrow a later declaration's inline args, exported or not. The body is
  // indented; it ends at the first column-0 line after the header that is not a
  // closing `}` / `)` (the next statement, export or comment).
  const headerEnd = source.indexOf("\n", at);
  if (headerEnd < 0) return undefined;
  const afterHeader = source.slice(headerEnd + 1);
  const nextTopLevel = afterHeader.search(/^[^\s})\]]/m);
  const declaration = source.slice(at, nextTopLevel < 0 ? source.length : headerEnd + 1 + nextTopLevel);
  const argsAt = declaration.indexOf("args: {");
  const handlerAt = declaration.indexOf("handler:", argsAt);
  if (argsAt < 0 || handlerAt < 0) return undefined;
  return /^[ \t]*bankAccountId[ \t]*:/m.test(declaration.slice(argsAt, handlerAt));
}

export function candidateNamesReceiptBank(source) {
  return candidateCommandNamesBank(source, "confirmDisbursement");
}

export async function runRehearsalCases(ctx) {
  const { results, orgId, recordCase, fireConcurrentReleases, tokens, config } = ctx;
  unproven = ctx.unproven;

  // TWO PEOPLE, AND THE PRODUCT INSISTS ON IT.
  //
  // The first working cloud run refused every release with "Deposit creator
  // cannot resolve their own deposit refund or forfeiture"
  // (`convex/utils/depositHelpers.ts`). That is a real segregation-of-duties
  // invariant, not an obstacle: the same person must not both take a customer's
  // money and decide it goes back out. It is the same rule the E2E bootstrap
  // documents for approvals, and it is exactly why that bootstrap seats TWO
  // identities.
  //
  // So the OWNER creates fixtures and the MANAGER resolves them, which is also
  // how a dealership actually works. Routing everything through one identity —
  // which is what this file did first — could not have exercised the money path
  // at all.
  const ownerCall = ctx.asSales;
  const ownerMust = ctx.salesMust;
  const reconcileFee = async (args) => {
    const result = await reconcileDealFeeCompat(ownerCall, args);
    if (!result.ok) fail(`financeDealCosts:reconcileDealFee failed: ${result.error}`);
    return result.value;
  };
  const resolverCall = ctx.asApprover;
  const resolverMust = ctx.approverMust;

  const bookkeeping = await openTheBooks({ orgId, ownerCall });
  results.push({
    id: "SETUP",
    description: "the fresh organization is brought to a chart + OPEN period through public mutations",
    status: "PASS",
    detail: bookkeeping.notes,
  });

  // ── A1 — the launch chart, on a genuinely fresh cloud deployment ───────────
  await recordCase(results, "A1", "the launch chart exists with 2110 as a LIABILITY", async () => {
    const accounts = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const unapplied = accounts.find((a) => a.code === "2110");
    if (!unapplied) fail("account 2110 is absent from the chart of this fresh organization");
    if (unapplied.type !== "LIABILITY") {
      fail(`2110 must be a LIABILITY — customer money received is not money earned — but is ${unapplied.type}`);
    }
    const legacy = accounts.find((a) => a.code === "1220");
    return {
      code2110: { code: unapplied.code, type: unapplied.type, name: unapplied.name },
      legacy1220Present: Boolean(legacy),
      accountCount: accounts.length,
    };
  });

  // ── A2 — an OPEN period, so nothing below is held for the wrong reason ─────
  await recordCase(results, "A2", "an accounting period is OPEN on this deployment", async () => {
    const periods = await ownerMust("query", "accountingPeriods:list", { orgId });
    const open = periods.filter((p) => p.status === "OPEN");
    if (open.length === 0) {
      fail("no OPEN accounting period — every posting below would be HELD, which would mask real failures");
    }
    return { openPeriods: open.length, totalPeriods: periods.length };
  });

  // ── D1 — a faithful lost-response retry, WITH server updates visible ───────
  await recordCase(
    results,
    "D1",
    "the SAME intent replayed after the server has moved on pays exactly once",
    async () => {
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "d1" });
      const key = `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`;
      const args = {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
        idempotencyKey: key,
      };

      await resolverMust("mutation", "deposits:release", args);
      const afterFirst = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });

      // The operator's response was lost. The server has since moved on — the
      // deposit row now carries releaseCount 1 and a released amount — and the
      // client, having never been told, submits the SAME intent again.
      const replay = await resolverCall("mutation", "deposits:release", args);
      if (!replay.ok) {
        fail(`a faithful retry of the same intent was REFUSED (${replay.error}); a retry must replay, not fail`);
      }
      const afterReplay = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });

      expectEqual(afterReplay.releasedAmountMinor, 2_000_000, "released amount after the replay");
      expectEqual(afterReplay.releaseCount, 1, "releaseCount after the replay");
      expectEqual(afterReplay.refundedAmountMinor, 2_000_000, "refunded amount after the replay");
      return {
        depositId: fx.depositId,
        afterFirst: { released: afterFirst.releasedAmountMinor, releaseCount: afterFirst.releaseCount },
        afterReplay: { released: afterReplay.releasedAmountMinor, releaseCount: afterReplay.releaseCount },
      };
    }
  );

  // ── D2 — a genuinely NEW payout must not be suppressed ─────────────────────
  await recordCase(
    results,
    "D2",
    "the next generation is a new command, so the freed remainder is actually paid",
    async () => {
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "d2" });
      const base = {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
      };
      await resolverMust("mutation", "deposits:release", {
        ...base,
        idempotencyKey: `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`,
      });

      // The second car falls away through a SUPPORTED operation, freeing its
      // share. No row is forced.
      await ownerMust("mutation", "deposits:allocateToVehicles", {
        orgId,
        quoteId: fx.quoteId,
        allocations: [
          { vehicleId: fx.vehicleA, amount: 2000 },
          { vehicleId: fx.vehicleB, amount: 0 },
        ],
      });

      await resolverMust("mutation", "deposits:release", {
        ...base,
        idempotencyKey: `release-deposit:${fx.depositId}:REFUNDED:CASH:gen1`,
      });

      const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
      expectEqual(after.releaseCount, 2, "releaseCount after the second genuine payout");
      expectEqual(after.releasedAmountMinor, 3_000_000, "released amount after the second genuine payout");
      return { depositId: fx.depositId, releaseCount: after.releaseCount, released: after.releasedAmountMinor };
    }
  );

  // ── D3 — the same key with different content is REFUSED, not replayed ──────
  await recordCase(results, "D3", "the same key with a changed refund method is refused", async () => {
    const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "d3" });
    const key = `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`;
    await resolverMust("mutation", "deposits:release", {
      orgId,
      depositId: fx.depositId,
      resolution: "REFUNDED",
      refundMethod: "CASH",
      idempotencyKey: key,
    });
    const conflict = await resolverCall("mutation", "deposits:release", {
      orgId,
      depositId: fx.depositId,
      resolution: "REFUNDED",
      refundMethod: "BANK_TRANSFER",
      idempotencyKey: key,
    });
    if (conflict.ok) {
      fail("a changed refund method under the same key was ACCEPTED — it must be refused, not silently deduped");
    }
    const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
    expectEqual(after.releaseCount, 1, "releaseCount after the refused conflict");
    return { refusal: conflict.error.slice(0, 200), releaseCount: after.releaseCount };
  });

  // ── D4 — an economic command with NO identity is refused before it posts ───
  await recordCase(results, "D4", "a release with no command identity is refused", async () => {
    const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "d4" });
    const naked = await resolverCall("mutation", "deposits:release", {
      orgId,
      depositId: fx.depositId,
      resolution: "REFUNDED",
      refundMethod: "CASH",
    });
    if (naked.ok) fail("a release with no idempotencyKey was accepted");
    const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
    expectEqual(after.releasedAmountMinor ?? 0, 0, "released amount after the refused unidentified command");
    return { refusal: naked.error.slice(0, 200) };
  });

  // ── C1 — SAME-KEY attempts in flight together ─────────────────────────────
  await recordCase(
    results,
    "C1",
    "two SAME-KEY releases in flight together pay the free balance exactly once",
    async () => {
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "c1" });
      const key = `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`;
      const args = {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
        idempotencyKey: key,
      };
      const attempts = await fireConcurrentReleases({
        convexUrl: config.convexUrl,
        attempts: [
          { label: "same-key-1", token: tokens.approver, args },
          { label: "same-key-2", token: tokens.approver, args },
        ],
      });

      // BEFORE the state is read: did both requests actually happen, together?
      const execution = assertBothAttemptsExecuted(attempts, ["same-key-1", "same-key-2"], {
        productRefusals: [NOTHING_LEFT_REFUSAL],
      });
      // Same key, same content: the second is a REPLAY and must be served the
      // first's result. A product refusal here is not a harness problem — it
      // is the command log failing to recognise its own key.
      for (const [label, outcome] of Object.entries(execution.outcomes)) {
        if (outcome !== "success") fail(`same-key attempt ${label} was refused by the product instead of replayed`);
      }

      const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
      expectEqual(after.releasedAmountMinor, 2_000_000, "released amount after two same-key concurrent attempts");
      expectEqual(after.releaseCount, 1, "releaseCount after two same-key concurrent attempts");
      return { execution, attempts, after: { released: after.releasedAmountMinor, releaseCount: after.releaseCount } };
    }
  );

  // ── C2 — DISTINCT-KEY attempts against ONE unchanged free balance ─────────
  //
  // The case the generation cannot answer on its own, and the reason this
  // rehearsal had to leave `convex-test`. Two DIFFERENT keys are, by identity
  // alone, two different commands — so nothing in the command log stops the
  // second. What must stop it is the server recomputing the free balance: the
  // loser either loses an OCC race and retries into "nothing left", or finds
  // nothing free and refuses. Either way the money leaves ONCE.
  await recordCase(
    results,
    "C2",
    "two DISTINCT-KEY releases in flight together cannot pay one free balance twice",
    async () => {
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "c2" });
      const base = {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
      };
      const attempts = await fireConcurrentReleases({
        convexUrl: config.convexUrl,
        attempts: [
          { label: "distinct-key-1", token: tokens.approver, args: { ...base, idempotencyKey: `rehearsal-c2-a-${uuid()}` } },
          { label: "distinct-key-2", token: tokens.approver, args: { ...base, idempotencyKey: `rehearsal-c2-b-${uuid()}` } },
        ],
      });

      const execution = assertBothAttemptsExecuted(attempts, ["distinct-key-1", "distinct-key-2"], {
        productRefusals: [NOTHING_LEFT_REFUSAL],
      });

      const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
      // The whole claim: the free 2,000 left the business once, no matter how
      // many distinct identities asked for it simultaneously.
      expectEqual(after.releasedAmountMinor, 2_000_000, "released amount after two distinct-key concurrent attempts");
      expectEqual(after.refundedAmountMinor, 2_000_000, "refunded amount after two distinct-key concurrent attempts");
      expectEqual(after.releaseCount, 1, "releaseCount after two distinct-key concurrent attempts");
      return { execution, attempts, after: { released: after.releasedAmountMinor, releaseCount: after.releaseCount } };
    }
  );

  // ── UNAUTH — authority is enforced by the SERVER, not by the client ───────
  //
  // This replaces a case that asserted "the salesperson cannot release a
  // deposit". That case could never have failed honestly: the bootstrap seats
  // the primary identity as OWNER, which holds every permission, so the case
  // would have been red for a reason that has nothing to do with authority.
  // An assertion that cannot distinguish the property it names from an
  // unrelated misconfiguration is not evidence.
  //
  // An UNAUTHENTICATED release is the version that cannot be wrong for an
  // incidental reason: no identity at all must never move money, whatever the
  // role mapping happens to be.
  await recordCase(results, "UNAUTH", "an unauthenticated release is refused", async () => {
    const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "unauth" });
    const attempt = await ctx.anonymousCall("mutation", "deposits:release", {
      orgId,
      depositId: fx.depositId,
      resolution: "REFUNDED",
      refundMethod: "CASH",
      idempotencyKey: `rehearsal-unauth-${uuid()}`,
    });
    if (attempt.ok) fail("a release with NO authentication was accepted");
    const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
    expectEqual(after.releasedAmountMinor ?? 0, 0, "released amount after the refused unauthenticated release");
    return { refusal: attempt.error.slice(0, 200) };
  });

  // ── TEN — naming an org you DO belong to is not the same as owning the row ─
  //
  // ⚠️ THIS CASE PASSED FOR THE WRONG REASON ONCE, WHICH IS WHY IT LOOKS LIKE
  // THIS NOW. It used to mutate one character of the real org id and assert the
  // refusal. It was refused — by the ARGUMENT VALIDATOR, because the mangled
  // string was not a well-formed Convex id at all. A green case that never
  // reached the ownership check is worse than no case: it reports tenancy as
  // proven while testing string syntax.
  //
  // The honest probe uses a SECOND REAL ORGANIZATION that the caller genuinely
  // belongs to and owns. Membership is then satisfied, the id is well-formed,
  // and the only thing standing between the caller and another tenant's money
  // is `requireOwnedRow` (TEN-1) — the exact check whose absence shipped two
  // cross-tenant Criticals.
  await recordCase(results, "TEN", "a VALID org the caller owns cannot reach another org's deposit", async () => {
    const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "ten" });
    const foreignOrgId = await resolverMust("mutation", "organizations:create", {
      name: `Rehearsal Second Dealership ${Date.now().toString(36)}`,
    });
    if (foreignOrgId === orgId) fail("the second organization is the same row; the probe would be vacuous");

    const attempt = await resolverCall("mutation", "deposits:release", {
      orgId: foreignOrgId,
      depositId: fx.depositId,
      resolution: "REFUNDED",
      refundMethod: "CASH",
      idempotencyKey: `rehearsal-tenancy-${uuid()}`,
    });
    if (attempt.ok) {
      fail("a release naming a DIFFERENT organization the caller owns was accepted — the deposit belongs to neither");
    }
    // The refusal must not be an argument-shape complaint, or this case has
    // quietly reverted to testing string syntax again.
    if (/ArgumentValidationError/i.test(attempt.error)) {
      fail(`the refusal came from the argument validator, not an ownership check: ${attempt.error.slice(0, 200)}`);
    }
    const after = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
    expectEqual(after.releasedAmountMinor ?? 0, 0, "released amount after the refused cross-tenant release");
    expectEqual(after.releaseCount ?? 0, 0, "releaseCount after the refused cross-tenant release");
    expectEqual(after.status, "HELD", "deposit status after the refused cross-tenant release");
    return { foreignOrgId, refusal: attempt.error.slice(0, 200) };
  });

  // ── A3 — the chart is not merely present, it is COMPLETE ──────────────────
  //
  // A1 proves 2110 exists and is a liability. That is one account. The product
  // has a set of accounts it requires by systemKey, and a chart missing any of
  // them posts into nothing — so the chart's own validator is the assertion,
  // rather than a list of codes this file would have to keep in step by hand.
  await recordCase(results, "A3", "the fresh chart satisfies the product's own system-account validator", async () => {
    const report = await ownerMust("query", "chartOfAccounts:validateSystemAccounts", { orgId });
    const missing = report?.missing ?? [];
    if (missing.length > 0) {
      fail(`the chart is missing required system accounts: ${missing.join(", ")}`);
    }
    return { missingSystemAccounts: missing.length, report: summarizeValidation(report) };
  });

  // ── B1 — the deposit row is reconciled TO THE BOOKS, not instead of them ───
  //
  // Every deposit case above reads `releasedAmountMinor` and `releaseCount` off
  // the deposit row. That is the row agreeing with itself. A release also emits
  // a domain event, a canonical payment and a journal, and the defect that
  // matters most in this lane — money reported as moved that did not move, or
  // moved twice — can sit entirely in the gap between the row and the ledger.
  //
  // So this case performs a release and then reconciles FOUR independent
  // surfaces for the same money: the deposit row, the accounting event, the
  // canonical payment, and the journal. It also replays the identical intent,
  // because a retry that quietly posted a SECOND event while leaving the row
  // untouched would pass every D-case in this file.
  await recordCase(
    results,
    "B1",
    "a release reconciles exactly across deposit row, accounting event, canonical payment and journal",
    async () => {
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "b1" });
      const args = {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
        idempotencyKey: `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`,
      };
      await resolverMust("mutation", "deposits:release", args);
      const replay = await resolverCall("mutation", "deposits:release", args);
      if (!replay.ok) fail(`the faithful replay was refused: ${replay.error.slice(0, 200)}`);

      const row = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
      expectEqual(row.releasedAmountMinor, 2_000_000, "released amount on the deposit row");
      expectEqual(row.releaseCount, 1, "releaseCount on the deposit row");

      // ONE event for this deposit, carrying the SAME amount the row claims.
      const events = await ownerMust("query", "accountingLedger:listAccountingEvents", {
        orgId,
        sourceType: "deposits",
        sourceId: String(fx.depositId),
        limit: 200,
      });
      const refunds = (events ?? []).filter((e) => e.eventType === "DEPOSIT_REFUNDED");
      expectEqual(refunds.length, 1, "DEPOSIT_REFUNDED events for this deposit (the replay must not post a second)");
      expectEqual(
        refunds[0]?.payload?.amountMinor,
        row.releasedAmountMinor,
        "the accounting event's amount against the deposit row's released amount"
      );

      // The canonical payment for that refund, found through the supported
      // listing rather than by constructing an id.
      // Matched on the REFERENCE, which the product writes as
      // `Deposit refund <depositId>`, rather than on the vehicle. The deposit's
      // vehicle is derived from the quote rather than passed in, so filtering by
      // vehicle would have been an assumption about a field this rehearsal never
      // sets — and one that would silently widen if a fixture ever shared a car.
      const payments = await listCollectionPayments({ orgId, ownerMust });
      const refundRows = payments.filter(
        (p) =>
          p.direction === "OUT" &&
          p.method === "REFUND" &&
          String(p.reference ?? "").includes(String(fx.depositId))
      );
      expectEqual(refundRows.length, 1, "outbound REFUND collection payments for this deposit");
      const canonicalId = refundRows[0]?.canonicalPaymentId;
      if (!canonicalId) fail("the refund collection payment carries no canonicalPaymentId — the books were not reached");
      const balance = await ownerMust("query", "subledger:getPaymentBalance", {
        orgId,
        paymentId: canonicalId,
      });
      if (!balance?.payment) fail("the canonical payment for this refund could not be read back");
      expectEqual(
        balance.payment.amountMinor,
        row.releasedAmountMinor,
        "the canonical payment's amount against the deposit row's released amount"
      );

      // THE JOURNAL — the surface this case NAMED and, until the owner-proxy read
      // the runner at 1c0bd6e48, never actually fetched. Three surfaces agreed
      // and the fourth was asserted by its title. B2's per-entry balance cannot
      // stand in for it: a balanced entry on the wrong accounts, or a second
      // balanced entry for the same refund, passes B2 and misstates the books.
      //
      // So: the ONE DEPOSIT_REFUNDED event's own journal entry, its lines
      // resolved through the org's chart, and the posting the product's rule
      // declares for a CASH refund — deposit liability released, cash paid out
      // — with the amount in the org's denomination and nothing else on it.
      const denom = await orgDenomination({ orgId, ownerMust });
      const expectedReleasedMinor = 2000 * denom.minorPerMajor;
      expectEqual(row.releasedAmountMinor, expectedReleasedMinor, `released amount in ${denom.currency} minor units`);
      const { keyOf } = await chartIndex({ orgId, ownerMust });
      const journal = await eventAndJournal({
        orgId,
        ownerMust,
        sourceType: "deposits",
        sourceId: fx.depositId,
        eventType: "DEPOSIT_REFUNDED",
      });
      expectEqual(journal.entry.status, "POSTED", "the refund journal entry's status");
      expectEqual(journal.entry.category, "SYSTEM", "the refund journal entry's category");
      expectExactLines(
        journal.lines,
        keyOf,
        [
          { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: expectedReleasedMinor },
          { key: "CASH_ON_HAND", creditMinor: expectedReleasedMinor },
        ],
        { currency: denom.currency, decimals: denom.decimals, what: "the deposit refund posting", customerId: fx.customerId }
      );
      // And every entry the ledger holds for this deposit is bound to one of the
      // deposit's OWN events — taking the deposit posts too (DEPOSIT_RECEIVED on
      // the same source), so "one entry for this source" would accuse the
      // product falsely; the fake caught that before the cloud did. What must
      // be true: no orphan entry for this source, and exactly one bound to the
      // refund. A second balanced entry for the refund, however it got there,
      // is the duplicate B2 cannot see.
      const depositEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", {
        orgId, sourceType: "deposits", sourceId: String(fx.depositId), limit: 200,
      });
      const eventIds = new Set((depositEvents ?? []).map((e) => String(e._id)));
      const allEntries = await allJournalEntries({ orgId, ownerMust });
      const forDeposit = (allEntries ?? []).filter(
        (e) => e.sourceType === "deposits" && String(e.sourceId) === String(fx.depositId)
      );
      const orphans = forDeposit.filter((e) => !eventIds.has(String(e.accountingEventId)));
      if (orphans.length > 0) {
        fail(`${orphans.length} journal entr(y/ies) for this deposit are bound to none of its events — a posting the event log does not know about`);
      }
      const refundEntries = forDeposit.filter((e) => String(e.accountingEventId) === String(journal.event._id));
      expectEqual(refundEntries.length, 1, "journal entries bound to this deposit's refund event");

      return {
        depositId: fx.depositId,
        row: { released: row.releasedAmountMinor, releaseCount: row.releaseCount },
        event: {
          count: refunds.length,
          amountMinor: refunds[0]?.payload?.amountMinor ?? null,
          eventVersion: refunds[0]?.eventVersion ?? null,
        },
        canonicalPayment: {
          id: String(canonicalId),
          amountMinor: balance.payment.amountMinor,
          status: balance.payment.status ?? null,
          unappliedMinor: balance.unappliedMinor ?? null,
        },
        journal: {
          entryId: String(journal.entry._id),
          journalNumber: journal.entry.journalNumber ?? null,
          currency: denom.currency,
          decimals: denom.decimals,
          lines: journal.lines.map((l) => ({
            account: keyOf.get(String(l.accountId)) ?? "?",
            debitMinor: l.debitMinor,
            creditMinor: l.creditMinor,
          })),
          entriesForThisDeposit: forDeposit.length,
          entriesBoundToRefund: refundEntries.length,
        },
      };
    }
  );

  // ── B2 — every journal entry balances, and nothing is stuck in the outbox ──
  //
  // Per-entry balance is the floor's wording and it is the right level: a GL
  // whose TOTAL debits equal its total credits can still contain two entries
  // that are individually wrong in opposite directions. Checking each entry
  // catches that; checking the sum does not.
  //
  // The outbox is the other half. A posting that failed on its way to the
  // ledger leaves the deposit row looking settled while the books never
  // received it, which is precisely the shape that would make every case above
  // pass while the dealership's accounts are wrong.
  await recordCase(
    results,
    "B2",
    "every journal entry balances per entry and no accounting event is stuck FAILED",
    async () => {
      const entries = await allJournalEntries({ orgId, ownerMust });
      const unbalanced = [];
      let linesRead = 0;
      for (const entry of entries ?? []) {
        // `listJournalEntries` returns the ENTRY rows only; the lines live in a
        // separate table and arrive through `getJournalEntry`. Summing a `lines`
        // field that the list query never returns would have made every entry
        // balance at 0 === 0 — a green check measuring nothing.
        const detail = await ownerMust("query", "accountingLedger:getJournalEntry", {
          orgId,
          journalEntryId: entry._id,
        });
        const lines = detail?.lines ?? [];
        if (lines.length === 0) {
          unbalanced.push({ entryId: String(entry._id), reason: "entry has no journal lines" });
          continue;
        }
        linesRead += lines.length;
        const debit = lines.reduce((sum, l) => sum + (l.debitMinor ?? 0), 0);
        const credit = lines.reduce((sum, l) => sum + (l.creditMinor ?? 0), 0);
        if (debit !== credit) {
          unbalanced.push({ entryId: String(entry._id), debit, credit });
        }
      }
      if (unbalanced.length > 0) {
        fail(`journal entries that do not balance: ${JSON.stringify(unbalanced).slice(0, 400)}`);
      }

      const failed = await ownerMust("query", "accountingOutbox:listPending", {
        orgId,
        status: "FAILED",
        limit: 200,
      });
      if ((failed ?? []).length > 0) {
        fail(
          `${failed.length} accounting event(s) are FAILED in the outbox — the rows above are settled but the ` +
            `books never received them: ${JSON.stringify(failed.slice(0, 3)).slice(0, 400)}`
        );
      }
      const pending = await ownerMust("query", "accountingOutbox:listPending", {
        orgId,
        status: "PENDING",
        limit: 200,
      });

      // An empty ledger would pass both checks above vacuously.
      if ((entries ?? []).length === 0) {
        fail("no journal entries exist at all — a balance check over nothing is not evidence");
      }
      return {
        journalEntries: entries.length,
        journalLinesChecked: linesRead,
        unbalancedEntries: 0,
        failedOutboxEvents: 0,
        pendingOutboxEvents: (pending ?? []).length,
      };
    }
  );
  // ── RT1 — the retry contract on OTHER identity-guarded economic commands ───
  //
  // `deposits.release` has D1. It is one command out of the thirty-eight the
  // census classifies IDENTITY_GUARDED, and the rehearsal INVOKES several of the
  // others to build its fixtures — which is not the same as proving anything
  // about them. Creating a deposit successfully says nothing about what a
  // second delivery of that same create does.
  //
  // The contract being tested is the one SCRUM-57 states: an economic command
  // identity is minted once per intent and preserved across retries, so a
  // replayed intent REPLAYS — it neither fails nor happens twice.
  //
  // Both halves matter and they fail differently. A replay that is REFUSED
  // (a uniqueness barrier, say) looks safe and is not: the operator is told the
  // command failed while the first one stands, and the natural next action is to
  // try again with fresh content. A replay that SUCCEEDS by acting twice is the
  // double-spend. So each case asserts the replay was accepted AND that it
  // returned the identity of the original row.
  await recordCase(
    results,
    "RT1",
    "replaying deposits.create and vehicles.create with the same identity replays rather than duplicating",
    async () => {
      const stamp = Date.now().toString(36);
      const vin = `RHSRT1${stamp.replace(/[ioq]/g, "z").toUpperCase()}`.padEnd(17, "0").slice(0, 17);
      const vehicleArgs = {
        orgId,
        vin,
        make: "Toyota",
        model: "Camry-rt1",
        year: 2022,
        mileage: 800,
        color: "Blue",
        fuelType: "Gasoline",
        transmission: "Automatic",
        sellingPrice: 22000,
        sourceType: "STOCK",
        status: "AVAILABLE",
        purchasePrice: 15000,
        purchasePaymentMethod: "CASH",
        idempotencyKey: `rehearsal-rt1-vehicle-${stamp}`,
      };
      const firstVehicle = await ownerMust("mutation", "vehicles:create", vehicleArgs);
      const vehicleReplay = await ownerCall("mutation", "vehicles:create", vehicleArgs);
      if (!vehicleReplay.ok) {
        fail(
          `replaying vehicles.create with the SAME identity was refused (${vehicleReplay.error.slice(0, 200)}). ` +
            `A refused retry is not a safe retry: the first command stands while the operator is told it failed.`
        );
      }
      if (String(vehicleReplay.value) !== String(firstVehicle)) {
        fail(
          `replaying vehicles.create returned a DIFFERENT id (${vehicleReplay.value} vs ${firstVehicle}) — ` +
            `the retry created a second vehicle`
        );
      }

      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `rt1-${stamp}`,
      });
      const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
        orgId,
        customerId,
        vehicleId: firstVehicle,
        vehicleItems: [{ vehicleId: firstVehicle, unitPrice: 22000 }],
        mode: "CASH",
        vehiclePrice: 22000,
        downPayment: 0,
        termMonths: 0,
      });
      const depositArgs = {
        orgId,
        quoteId,
        amount: 5000,
        method: "CASH",
        idempotencyKey: `rehearsal-rt1-deposit-${stamp}`,
      };
      const firstDeposit = await ownerMust("mutation", "deposits:create", depositArgs);
      const depositReplay = await ownerCall("mutation", "deposits:create", depositArgs);
      if (!depositReplay.ok) {
        fail(`replaying deposits.create with the SAME identity was refused: ${depositReplay.error.slice(0, 200)}`);
      }
      if (String(depositReplay.value) !== String(firstDeposit)) {
        fail(
          `replaying deposits.create returned a DIFFERENT id (${depositReplay.value} vs ${firstDeposit}) — ` +
            `the customer's money was recorded twice`
        );
      }

      // And the row count is the real arbiter: ids could agree while a second
      // row existed, if the command returned something cached.
      const rows = await ownerMust("query", "deposits:listByVehicle", { orgId, vehicleId: firstVehicle });
      const mine = (rows ?? []).filter((r) => String(r._id) === String(firstDeposit));
      expectEqual(mine.length, 1, "deposit rows for this vehicle after the replay");
      expectEqual((rows ?? []).length, 1, "TOTAL deposit rows for this vehicle after the replay");

      return {
        vehicle: { id: String(firstVehicle), replayReturnedSameId: true },
        deposit: { id: String(firstDeposit), replayReturnedSameId: true, rowsForVehicle: rows.length },
        commandsProven: ["vehicles.create", "deposits.create"],
        commandsStillUnproven:
          "RT2 covers seven more (and proves fixedAssets.capitalize is refused during the pilot); the remaining IDENTITY_GUARDED commands have no cloud retry proof — see the evidence inventory",
      };
    }
  );

  // ── RT2 — the retry contract on the commands the floor ORDERED by name ────
  //
  // The owner-proxy's list, verbatim: createReceivable, the whole
  // createInstallmentPlan, fixedAssets.capitalize, partnerEquity.add with an
  // opening contribution, recordEquityMovement, vehicles.createReservation,
  // workOrders.create, and workOrders.update's state barrier. Not the census;
  // these eight. Seven replay once. fixedAssets.capitalize is refused during the
  // pilot (SCRUM-560), so its step proves the refusal instead of a replay.
  //
  // Each proof has two halves. The IDENTITY half is RT1's contract — a replay
  // is accepted and returns the original identity. The FOOTPRINT half is what
  // makes the first half worth anything: exactly ONE accounting occurrence for
  // the thing created, and exactly one row where the product lists rows. A
  // command can hand back the same id twice and still have posted twice.
  await recordCase(
    results,
    "RT2",
    "seven named economic commands replay once and leave one footprint each; fixedAssets.capitalize is refused (pilot)",
    async () => {
      const stamp = Date.now().toString(36);
      const denom = await orgDenomination({ orgId, ownerMust });
      const m = denom.minorPerMajor;
      const dueDate = Date.now() + 14 * 24 * 60 * 60 * 1000;
      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `rt2-${stamp}`,
      });
      const oneEvent = async (sourceType, sourceId, eventType, what) => {
        const events = await ownerMust("query", "accountingLedger:listAccountingEvents", {
          orgId, sourceType, sourceId: String(sourceId), limit: 200,
        });
        const n = (events ?? []).filter((e) => e.eventType === eventType).length;
        expectEqual(n, 1, `${eventType} occurrences for ${what}`);
      };
      const proven = {};

      // 1. createReceivable — one debt, one RECEIVABLE_CREATED.
      const receivableId = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "collections:createReceivable", what: "collections.createReceivable",
        args: {
          orgId, customerId, sourceType: "OTHER", creditSystemKey: "MISCELLANEOUS_INCOME",
          title: `Rehearsal RT2 receivable ${stamp}`, amount: 300, dueDate,
          idempotencyKey: `rehearsal-rt2-recv-${stamp}`,
        },
      });
      await oneEvent("receivables", receivableId, "RECEIVABLE_CREATED", "the receivable");
      // Scoped by the run's own title, not by the id the replay returned: a
      // second row under a fresh id is exactly what an id-scoped check misses.
      const titledA = await receivablesTitled({ orgId, ownerMust, title: `Rehearsal RT2 receivable ${stamp}` });
      expectEqual(titledA.length, 1, "receivable rows carrying this run's title after create + replay");
      expectEqual(String(titledA[0]._id), String(receivableId), "the one titled row is the one the command returned");
      proven["collections.createReceivable"] = { id: String(receivableId), rowsTitled: titledA.length };

      // 2. createInstallmentPlan — the WHOLE plan: three debts, three events,
      //    and the replay returns the same three ids, not three more.
      const planIds = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "collections:createInstallmentPlan", what: "collections.createInstallmentPlan",
        args: {
          orgId, customerId, sourceType: "OTHER", creditSystemKey: "MISCELLANEOUS_INCOME",
          title: `Rehearsal RT2 plan ${stamp}`, totalAmount: 900, installmentCount: 3, firstDueDate: dueDate,
          idempotencyKey: `rehearsal-rt2-plan-${stamp}`,
        },
      });
      if (!Array.isArray(planIds)) fail(`createInstallmentPlan returned ${JSON.stringify(planIds)} rather than the plan's receivable ids`);
      expectEqual(planIds.length, 3, "receivables minted by a three-instalment plan");
      let planTotal = 0;
      for (const rid of planIds) {
        await oneEvent("receivables", rid, "RECEIVABLE_CREATED", `instalment ${rid}`);
        const row = await findReceivable({ orgId, ownerMust, receivableId: rid });
        planTotal += row.originalAmount ?? row.outstandingAmount ?? 0;
      }
      expectEqual(planTotal, 900, "the plan's instalments sum to the plan total");
      // Instalments are titled "<plan> #i"; the plan itself is the product's own
      // grouping key, paymentPlanLabel. The first cloud run of this check read
      // the plan title verbatim and found 0 of 3 — the fake had been too kind.
      const titledPlan = await receivablesTitled({ orgId, ownerMust, planLabel: `Rehearsal RT2 plan ${stamp}` });
      expectEqual(titledPlan.length, 3, "receivable rows carrying the plan's title after create + replay");
      const planIdSet = new Set(planIds.map(String));
      if (!titledPlan.every((r) => planIdSet.has(String(r._id)))) {
        fail("a receivable carrying the plan's title is not one of the ids the plan returned — a row the replay minted");
      }
      proven["collections.createInstallmentPlan"] = { ids: planIds.map(String), total: planTotal, rowsTitled: titledPlan.length };

      // 3. fixedAssets.capitalize — OFF for the pilot (SCRUM-560 / SCRUM-760 owner ruling c23812, ruling 4).
      //    The expected-refusal cell: the call and its replay are both refused server-side with the
      //    stable code, and no asset row carrying the name exists afterwards. Re-enabling the lifecycle
      //    converts this back into the replay-once proof in the same change.
      const assetName = `Rehearsal RT2 lift ${stamp}`;
      const capitalizeArgs = {
        orgId, name: assetName, purchaseDate: Date.now(), costMinor: 1500 * m,
        usefulLifeMonths: 12, paymentMethod: "CASH", idempotencyKey: `rehearsal-rt2-asset-${stamp}`,
      };
      for (const attempt of ["first call", "replay"]) {
        const refused = await ownerCall("mutation", "fixedAssets:capitalize", capitalizeArgs);
        if (refused.ok) fail(`fixedAssets.capitalize ${attempt} was ACCEPTED, but the pilot blocks the fixed-asset lifecycle server-side`);
        expectEqual(refused.errorCode, "FIXED_ASSET_LIFECYCLE_DISABLED", `fixedAssets.capitalize ${attempt} refusal code`);
      }
      const assetsPage = await ownerMust("query", "fixedAssets:list", { orgId, paginationOpts: { numItems: 200, cursor: null } });
      const sameName = (assetsPage?.page ?? []).filter((a) => a.name === assetName);
      expectEqual(sameName.length, 0, "fixed-asset rows carrying the refused capitalization's name");
      proven["fixedAssets.capitalize"] = { refusalCode: "FIXED_ASSET_LIFECYCLE_DISABLED", rowsCarryingTheName: sameName.length };

      // 4. partnerEquity.add WITH opening capital — one partner, one movement,
      //    one CAPITAL_CONTRIBUTED.
      const partnerId = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "partnerEquity:add", what: "partnerEquity.add",
        args: {
          orgId, partnerName: `Rehearsal Partner ${stamp}`, openingContributionMinor: 2500 * m, paymentMethod: "CASH",
          idempotencyKey: `rehearsal-rt2-partner-${stamp}`,
        },
      });
      const partnersPage = await ownerMust("query", "partnerEquity:list", { orgId, paginationOpts: { numItems: 200, cursor: null } });
      const samePartner = (partnersPage?.page ?? []).filter((p) => p.partnerName === `Rehearsal Partner ${stamp}`);
      expectEqual(samePartner.length, 1, "partner rows carrying this name after the replay");
      let txs = await ownerMust("query", "partnerEquity:listTransactions", { orgId, partnerId });
      expectEqual((txs ?? []).length, 1, "equity movements for the partner after add + replay");
      await oneEvent("partnerEquityTransactions", txs[0]._id, "CAPITAL_CONTRIBUTED", "the opening contribution");
      expectEqual(txs[0].amountMinor, 2500 * m, "the opening contribution's amount");
      proven["partnerEquity.add"] = { id: String(partnerId), movementId: String(txs[0]._id) };

      // 5. recordEquityMovement — a DRAW the balance would permit TWICE, so the
      //    balance check is not the barrier; identity is.
      const drawId = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "partnerEquity:recordEquityMovement", what: "partnerEquity.recordEquityMovement",
        args: {
          orgId, partnerId, type: "DRAW", amountMinor: 500 * m, paymentMethod: "CASH",
          idempotencyKey: `rehearsal-rt2-draw-${stamp}`,
        },
      });
      txs = await ownerMust("query", "partnerEquity:listTransactions", { orgId, partnerId });
      expectEqual((txs ?? []).length, 2, "equity movements for the partner after the draw + replay");
      await oneEvent("partnerEquityTransactions", drawId, "PARTNER_DREW", "the draw");
      proven["partnerEquity.recordEquityMovement"] = { id: String(drawId) };

      // 6. vehicles.createReservation WITH a deposit — one reservation, one
      //    deposit row for the car, one DEPOSIT_RECEIVED.
      const reservedVehicle = await makeVehicle({ orgId, ownerMust, label: "rt2res" });
      const reservationId = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "vehicles:createReservation", what: "vehicles.createReservation",
        args: {
          orgId, vehicleId: reservedVehicle, customerId, depositAmount: 300, depositMethod: "CASH",
          idempotencyKey: `rehearsal-rt2-reservation-${stamp}`,
        },
      });
      const reservationDeposits = await ownerMust("query", "deposits:listByVehicle", { orgId, vehicleId: reservedVehicle });
      expectEqual((reservationDeposits ?? []).length, 1, "deposit rows for the reserved vehicle after create + replay");
      await oneEvent("deposits", reservationDeposits[0]._id, "DEPOSIT_RECEIVED", "the reservation deposit");
      expectEqual(reservationDeposits[0].amountMinor ?? reservationDeposits[0].amount * m, 300 * m, "the reservation deposit's amount");
      // The PRIMARY row too, not only its deposit and event. Codex A-RT2-RESERVATION:
      // a replay that returns the original id, inserts a second
      // vehicleReservations row under a fresh id and duplicates nothing else
      // passed — the product lists reservations through getReservationHistory,
      // so the fact is publicly measurable.
      const history = await ownerMust("query", "vehicles:getReservationHistory", { orgId, vehicleId: reservedVehicle });
      const reservationRows = (history ?? []).filter((h) => h.origin === "RESERVATION");
      expectEqual(reservationRows.length, 1, "reservation rows for the vehicle after create + replay");
      expectEqual(String(reservationRows[0]._id), String(reservationId), "the one reservation row is the one the command returned");
      proven["vehicles.createReservation"] = {
        id: String(reservationId),
        depositId: String(reservationDeposits[0]._id),
        reservationRows: reservationRows.length,
      };

      // 7. workOrders.create COMPLETED — the expense is minted BEFORE the work
      //    order row exists, so nothing durable could identify a retry but the
      //    intent identity. One work order, one expense, one EXPENSE_POSTED.
      const woVehicle = await makeVehicle({ orgId, ownerMust, label: "rt2wo" });
      const task = { id: `t-${stamp}`, description: "Brake pads", partsCost: 100, laborCost: 50, completed: true };
      const workOrderId = await replayMustReturnSame({
        call: ownerCall, must: ownerMust, fnPath: "workOrders:create", what: "workOrders.create",
        args: {
          orgId, vehicleId: woVehicle, title: `Rehearsal RT2 WO ${stamp}`, status: "COMPLETED", tasks: [task],
          idempotencyKey: `rehearsal-rt2-wo-${stamp}`,
        },
      });
      const wos = await ownerMust("query", "workOrders:list", { orgId, vehicleId: woVehicle });
      expectEqual((wos ?? []).length, 1, "work orders for the vehicle after create + replay");
      const wo = wos[0];
      if (!wo.expenseId) fail("the COMPLETED work order carries no expenseId — its cost never reached the books");
      await oneEvent("expenses", wo.expenseId, "EXPENSE_POSTED", "the work order's expense");
      proven["workOrders.create"] = { id: String(workOrderId), expenseId: String(wo.expenseId) };

      // 8. workOrders.update's STATE BARRIER — an OPEN order completed through
      //    update posts once; a second update against the posted expense is
      //    REFUSED as locked, and the footprint stays at one.
      const barrierVehicle = await makeVehicle({ orgId, ownerMust, label: "rt2bar" });
      const openId = await ownerMust("mutation", "workOrders:create", {
        orgId, vehicleId: barrierVehicle, title: `Rehearsal RT2 barrier ${stamp}`, status: "OPEN",
        tasks: [{ ...task, completed: false }], idempotencyKey: `rehearsal-rt2-open-${stamp}`,
      });
      await ownerMust("mutation", "workOrders:update", {
        orgId, workOrderId: openId, title: `Rehearsal RT2 barrier ${stamp}`, status: "COMPLETED", tasks: [task],
      });
      const afterComplete = (await ownerMust("query", "workOrders:list", { orgId, vehicleId: barrierVehicle })).find(
        (w) => String(w._id) === String(openId)
      );
      if (!afterComplete?.expenseId) fail("completing the work order through update posted no expense");
      await oneEvent("expenses", afterComplete.expenseId, "EXPENSE_POSTED", "the work order completed through update");
      const locked = await ownerCall("mutation", "workOrders:update", {
        orgId, workOrderId: openId, title: `Rehearsal RT2 barrier ${stamp} edited`, status: "COMPLETED", tasks: [task],
      });
      if (locked.ok) fail("a second update against a work order with a POSTED expense was ACCEPTED — the state barrier is open");
      if (!/locked/i.test(String(locked.error))) {
        unproven(`the second update was refused, but not by the state barrier: ${String(locked.error).slice(0, 160)}`);
      }
      await oneEvent("expenses", afterComplete.expenseId, "EXPENSE_POSTED", "the work order after the refused edit");
      const afterRefusal = (await ownerMust("query", "workOrders:list", { orgId, vehicleId: barrierVehicle })).find(
        (w) => String(w._id) === String(openId)
      );
      expectEqual(afterRefusal?.title, `Rehearsal RT2 barrier ${stamp}`, "the locked work order's title after the refused edit");
      proven["workOrders.update"] = { id: String(openId), expenseId: String(afterComplete.expenseId), refusal: String(locked.error).slice(0, 120) };

      return { currency: denom.currency, commandsProven: Object.keys(proven), proven };
    }
  );

  // ── RC1 — receipt allocation, and the money the dealership still OWES ──────
  //
  // A customer pays MORE than the invoice. The excess is not income and it is
  // not the dealership's — it is a liability that must be visible, discoverable
  // and dischargeable (ACC-9). The floor asks for receipt allocation AND
  // retained-money reconciliation together, because the failure that matters is
  // the pair coming apart: an over-payment that settles the receivable and then
  // cannot be found, or is found and quietly counted as revenue.
  //
  // Driven end to end through public mutations: receivable → over-payment →
  // read the retained position back → apply it to a SECOND receivable and watch
  // the liability fall to nothing.
  await recordCase(
    results,
    "RC1",
    "money received beyond any claim is retained as a discoverable, dischargeable liability",
    async () => {
      const stamp = Date.now().toString(36);
      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `rc1-${stamp}`,
      });
      const dueDate = Date.now() + 7 * 24 * 60 * 60 * 1000;
      const firstReceivable = await ownerMust("mutation", "collections:createReceivable", {
        orgId,
        customerId,
        sourceType: "OTHER",
        // The product REFUSES to infer a credit account from an ambiguous source
        // type, and it is right to: guessing which account a receivable credits
        // is how revenue ends up in the wrong place with no error anywhere.
        creditSystemKey: "MISCELLANEOUS_INCOME",
        title: `Rehearsal invoice A ${stamp}`,
        amount: 1000,
        dueDate,
        idempotencyKey: `rehearsal-rc1-recv-a-${stamp}`,
      });
      const secondReceivable = await ownerMust("mutation", "collections:createReceivable", {
        orgId,
        customerId,
        sourceType: "OTHER",
        // The product REFUSES to infer a credit account from an ambiguous source
        // type, and it is right to: guessing which account a receivable credits
        // is how revenue ends up in the wrong place with no error anywhere.
        creditSystemKey: "MISCELLANEOUS_INCOME",
        title: `Rehearsal invoice B ${stamp}`,
        amount: 400,
        dueDate,
        idempotencyKey: `rehearsal-rc1-recv-b-${stamp}`,
      });

      // ⚠️ RETAINED CREDIT DOES NOT COME FROM OVER-PAYING AN INVOICE.
      //
      // My first version paid 1,500 against the 1,000 invoice and expected 500
      // to be retained. The product refused: "Payment amount cannot exceed the
      // outstanding receivable amount." That guard is right — an allocation
      // that exceeds what is owed is not an over-payment, it is a mis-keyed
      // allocation, and silently turning it into a credit would hide the
      // mistake.
      //
      // Money the dealership holds without a claim against it arrives as a
      // receipt ON ACCOUNT: a payment with no receivable named. So the two
      // things the floor asks about are genuinely two operations, and this case
      // exercises both — ALLOCATION against an invoice, then RETENTION of
      // unapplied money.
      const allocationPaymentId = await ownerMust("mutation", "collections:recordPayment", {
        orgId,
        receivableId: firstReceivable,
        customerId,
        amount: 1000,
        method: "CASH",
        paymentDate: Date.now(),
        reference: `Rehearsal RC1 allocation ${stamp}`,
        idempotencyKey: `rehearsal-rc1-pay-${stamp}`,
      });

      // 500 on account — no receivable named, so none of it is allocated.
      const onAccountPaymentId = await ownerMust("mutation", "collections:recordPayment", {
        orgId,
        customerId,
        amount: 500,
        method: "CASH",
        paymentDate: Date.now(),
        reference: `Rehearsal RC1 on account ${stamp}`,
        idempotencyKey: `rehearsal-rc1-onaccount-${stamp}`,
      });

      // The retained position is read through the operator-facing query, not
      // reconstructed here. A liability with no discoverable discharge path is
      // the defect SCRUM-218-C exists to have closed, so reading it the way an
      // operator would IS part of the assertion.
      //
      // PAGED PROPERLY, because `onlyRemaining` filters the PAGE and not the
      // query: a page can come back EMPTY while `isDone` is still false. A
      // single read would have reported "no retained credit" -- a financial
      // accusation -- for a position sitting on page two. The query documents
      // this in its own argument doc; I wrote the single-read version first.
      const positions = await readRetainedCredits({ orgId, customerId, ownerMust });
      if (positions.length === 0) {
        fail(
          "the receipt on account left NO retained-credit position - 500 of the customer's money is unaccounted " +
            "for, and an operator has no supported way to find or return it"
        );
      }
      const remainingMinor = positions.reduce((sum, p) => sum + (p.remainingUnappliedMinor ?? 0), 0);

      // ⚠️ THE DENOMINATION COMES FROM THE ORGANIZATION, NEVER FROM THE AMOUNT.
      //
      // The first version of this case derived the scale from the retained
      // amount itself (`scale = remaining / 500`) and then checked that
      // `remaining == 500 * scale` — which any amount divisible by 500 passes.
      // The owner-proxy read it and named it. The expectation is now built from
      // the org's currency and the product's own denomination table, and the
      // figure under test is not consulted.
      const denom = await orgDenomination({ orgId, ownerMust });
      const scale = denom.minorPerMajor;
      expectEqual(remainingMinor, 500 * scale, `retained credit remaining after a 500 ${denom.currency} receipt on account`);

      // THE RECEIPTS THEMSELVES, ON THE BOOKS. The allocation posts cash against
      // the receivable; the on-account receipt posts cash against 2110 — the
      // unapplied-receipts LIABILITY (ACC-9) — and nothing against revenue.
      const { keyOf, accountOf } = await chartIndex({ orgId, ownerMust });
      const allocation = await eventAndJournal({
        orgId, ownerMust, sourceType: "collectionPayments", sourceId: allocationPaymentId, eventType: "COLLECTION_PAYMENT",
      });
      expectExactLines(
        allocation.lines, keyOf,
        [{ key: "CASH_ON_HAND", debitMinor: 1000 * scale }, { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 1000 * scale }],
        { currency: denom.currency, decimals: denom.decimals, what: "the allocated receipt", customerId }
      );
      const onAccount = await eventAndJournal({
        orgId, ownerMust, sourceType: "collectionPayments", sourceId: onAccountPaymentId, eventType: "COLLECTION_PAYMENT",
      });
      expectExactLines(
        onAccount.lines, keyOf,
        [{ key: "CASH_ON_HAND", debitMinor: 500 * scale }, { key: "UNAPPLIED_CUSTOMER_RECEIPTS_LIABILITY", creditMinor: 500 * scale }],
        { currency: denom.currency, decimals: denom.decimals, what: "the receipt on account", customerId }
      );

      // THE CONTROL BALANCE. The retained position is a subledger view; the
      // liability the dealership actually carries is the 2110 balance for this
      // customer in the GL. They must agree — a position that says 500 while
      // the control account says something else is the books disagreeing with
      // the operator's screen.
      const unappliedAccount = accountOf.get("UNAPPLIED_CUSTOMER_RECEIPTS_LIABILITY");
      const arAccount = accountOf.get("ACCOUNTS_RECEIVABLE_CUSTOMERS");
      if (!unappliedAccount || !arAccount) fail("the chart carries no 2110 / AR system account to reconcile against");
      const glBefore = await customerNetOnAccount({ orgId, ownerMust, accountId: unappliedAccount, customerId });
      expectEqual(
        glBefore.credit - glBefore.debit,
        remainingMinor,
        "2110 net credit for this customer in the GL against the retained position"
      );

      const position = positions[0];
      const movementId = position.receiptMovementId;
      if (!movementId) {
        fail(
          `the retained position carries no receipt-movement id, so applyRetainedCredit has no supported way to ` +
            `obtain its own argument: ${JSON.stringify(position).slice(0, 300)}`
        );
      }
      // The product states this precondition itself: a credit whose own journal
      // is still queued is visible but not yet applicable. Applying anyway and
      // then reporting the refusal as a defect would be an accusation about
      // timing rather than about behaviour.
      if (position.receiptPosted === false) {
        unproven(
          "the receipt's own journal has not posted yet, so applyRetainedCredit is legitimately not applicable; " +
            "the retained POSITION is proven, its discharge is not"
        );
      }

      const applied = await ownerCall("mutation", "collections:applyRetainedCredit", {
        orgId,
        receiptMovementId: movementId,
        receivableId: secondReceivable,
        requestedAmount: 400,
        idempotencyKey: `rehearsal-rc1-apply-${stamp}`,
      });
      if (!applied.ok) {
        fail(`applying the retained credit to a second invoice was refused: ${applied.error.slice(0, 200)}`);
      }

      const afterPositions = await readRetainedCredits({ orgId, customerId, ownerMust });
      const afterRemaining = afterPositions.reduce((sum, p) => sum + (p.remainingUnappliedMinor ?? 0), 0);
      expectEqual(afterRemaining, 100 * scale, "retained credit remaining after applying 400 of the 500");

      // The discharge is a posting too: 2110 down by 400, AR down by 400, and
      // the customer's control balances land where independent arithmetic says
      // — 2110 at 100 credit; AR at zero (1,000 + 400 owed, 1,000 + 400 settled).
      const applicationId = String(applied.value?.applicationId ?? "");
      if (!applicationId) fail(`applyRetainedCredit returned no applicationId: ${JSON.stringify(applied.value).slice(0, 200)}`);
      const applied400 = await eventAndJournal({
        orgId, ownerMust, sourceType: "receiptApplications", sourceId: applicationId, eventType: "RECEIPT_CREDIT_APPLIED",
        pick: (e) => String(e.payload?.applicationId ?? "") === applicationId,
      });
      expectExactLines(
        applied400.lines, keyOf,
        [{ key: "UNAPPLIED_CUSTOMER_RECEIPTS_LIABILITY", debitMinor: 400 * scale }, { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 400 * scale }],
        { currency: denom.currency, decimals: denom.decimals, what: "the retained-credit application", customerId }
      );
      const glAfter = await customerNetOnAccount({ orgId, ownerMust, accountId: unappliedAccount, customerId });
      expectEqual(glAfter.credit - glAfter.debit, 100 * scale, "2110 net credit for this customer after applying 400");
      expectEqual(glAfter.credit - glAfter.debit, afterRemaining, "2110 GL balance against the retained position after the application");
      const arNet = await customerNetOnAccount({ orgId, ownerMust, accountId: arAccount, customerId });
      expectEqual(arNet.debit, 1400 * scale, "AR debits for this customer (two receivables created)");
      expectEqual(arNet.credit, 1400 * scale, "AR credits for this customer (1,000 allocated + 400 applied)");

      return {
        customerId: String(customerId),
        currency: denom.currency,
        minorUnitScale: scale,
        retainedAfterReceiptOnAccount: remainingMinor,
        retainedAfterApplying400: afterRemaining,
        gl: {
          unapplied2110NetCreditBefore: glBefore.credit - glBefore.debit,
          unapplied2110NetCreditAfter: glAfter.credit - glAfter.debit,
          arDebits: arNet.debit,
          arCredits: arNet.credit,
        },
        postings: {
          allocation: String(allocation.entry._id),
          onAccount: String(onAccount.entry._id),
          application: String(applied400.entry._id),
        },
        commandsExercised: ["collections.createReceivable", "collections.recordPayment", "collections.applyRetainedCredit"],
      };
    }
  );

  // ── RV1 — returning a CLEARED cheque is an expected refusal for the pilot (SCRUM-760) ──
  //
  // While the door is blocked the case proves the refusal and that the accounting
  // events, the clearing entry and its lines, the receivable, the cheque status and the FAILED outbox
  // list are unchanged (other tables are not read here). When the door is activated (post-pilot, after its own certification) this becomes the full reversal cell again:
  // ACC-3, the reversal must be SYMMETRIC (the money comes back off and the history stays: the original
  // posting remains with a linked, equal-and-opposite reversing entry, and the debt is owed again).
  await recordCase(
    results,
    "RV1",
    "returning a CLEARED cheque is refused with the pilot containment code and the clearing, the settled debt and the ledger are untouched",
    async () => {
      const stamp = Date.now().toString(36);
      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `rv1-${stamp}`,
      });
      const dueDate = Date.now() + 7 * 24 * 60 * 60 * 1000;
      const receivableId = await ownerMust("mutation", "collections:createReceivable", {
        orgId,
        customerId,
        sourceType: "CHEQUE",
        creditSystemKey: "MISCELLANEOUS_INCOME",
        title: `Rehearsal cheque invoice ${stamp}`,
        amount: 1200,
        dueDate,
        idempotencyKey: `rehearsal-rv1-recv-${stamp}`,
      });

      const chequeId = await ownerMust("mutation", "collections:registerCheque", {
        orgId,
        receivableId,
        customerId,
        bank: "Rehearsal Bank",
        chequeNumber: `RV1${stamp}`.slice(0, 20),
        chequeDate: dueDate,
        amount: 1200,
      });

      await ownerMust("mutation", "collections:depositCheque", { orgId, chequeId });
      const denom = await orgDenomination({ orgId, ownerMust });
      const clearingBankId = await ownerMust("mutation", "bankAccounts:create", {
        orgId,
        name: `Rehearsal cheque bank ${stamp}`,
        currency: denom.currency,
        openingBalanceMinor: 0,
        openingBalanceDate: Date.now(),
      });
      if (!clearingBankId) fail("bankAccounts:create returned no id for the cheque clearing bank");
      const feeBankId = await ownerMust("mutation", "bankAccounts:create", {
        orgId,
        name: `Rehearsal cheque fee bank ${stamp}`,
        currency: denom.currency,
        openingBalanceMinor: 0,
        openingBalanceDate: Date.now(),
      });
      if (!feeBankId || String(feeBankId) === String(clearingBankId)) fail("bankAccounts:create returned no distinct bank for the cheque return fee");
      // OWNER, not the MANAGER. `clearCheque` requires manage:finance and the
      // seated MANAGER does not hold it, so the cloud run refused with
      // "Forbidden: Missing required permissions: manage:finance".
      //
      // Worth being precise about why this is not the deposits.release
      // situation: there the product REFUSES the deposit's creator on purpose,
      // so using two people is the behaviour under test. Here it is an ordinary
      // permission, and routing the call through an identity that legitimately
      // holds it is fixture correctness, not a weakened guard.
      await ownerMust("mutation", "collections:clearCheque", {
        orgId,
        chequeId,
        bankAccountId: clearingBankId,
        idempotencyKey: `rehearsal-rv1-clear-${stamp}`,
      });

      // THE CLEARING, ON THE BOOKS. The cleared cheque is a collection payment
      // (found by its chequeId, not by position in a list), whose ONE receipt
      // occurrence posts bank against the receivable — 1,200, in the org's
      // denomination, nothing else. The receivable itself reads PAID at zero.
      const scale = denom.minorPerMajor;
      const { keyOf } = await chartIndex({ orgId, ownerMust });
      const payments = await listCollectionPayments({ orgId, ownerMust });
      const chequePayments = payments.filter((p) => String(p.chequeId ?? "") === String(chequeId));
      expectEqual(chequePayments.length, 1, "collection payment rows for this cheque after clearing");
      const paymentId = chequePayments[0]._id;
      const cleared = await eventAndJournal({
        orgId, ownerMust, sourceType: "collectionPayments", sourceId: paymentId, eventType: "COLLECTION_PAYMENT",
      });
      const clearingLines = [
        { key: "BANK_ACCOUNT", debitMinor: 1200 * scale },
        { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 1200 * scale },
      ];
      expectExactLines(cleared.lines, keyOf, clearingLines, {
        currency: denom.currency, decimals: denom.decimals, what: "the cheque clearing", customerId,
      });
      const clearedBankLine = cleared.lines.find((line) => keyOf.get(String(line.accountId)) === "BANK_ACCOUNT");
      expectEqual(String(clearedBankLine?.bankAccountId), String(clearingBankId), "the cheque clearing's physical bank");
      const settled = await findReceivable({ orgId, ownerMust, receivableId });
      expectEqual(settled.outstandingAmount, 0, "outstanding on the receivable after the cheque cleared");
      expectEqual(settled.status, "PAID", "receivable status after the cheque cleared");
      const clearingLineShape = cleared.lines
        .map((l) => `${keyOf.get(String(l.accountId))}|${l.debitMinor}|${l.creditMinor}`)
        .sort((a, b) => a.localeCompare(b));

      // SCRUM-760 decision B (door-census gap 3): reversing a cheque AFTER the bank cleared it is a
      // post-delivery money reversal that the narrow pilot blocks server-side. This is an EXPECTED-REFUSAL
      // cell: an authorized actor with valid arguments (including a valid return fee bank) is refused with
      // the specific containment code, and the clearing, the settled debt and the ledger are all untouched.
      // Re-enabling the door converts this back into the full reversal cell in the same change.
      const preReturnFailedOutbox = await ownerMust("query", "accountingOutbox:listPending", { orgId, status: "FAILED", limit: 200 });
      const preReturnFailedIds = (preReturnFailedOutbox ?? []).map((row) => String(row._id)).sort((a, b) => a.localeCompare(b));
      const preReturnEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", { orgId, limit: 200 });
      const preReturnEventIds = (preReturnEvents ?? []).map((event) => String(event._id)).sort((a, b) => a.localeCompare(b));
      const returned = await ownerCall("mutation", "collections:returnClearedCheque", {
        orgId,
        chequeId,
        returnReason: "Rehearsal bounce",
        bankFeeMinor: 500,
        bankFeeBankAccountId: feeBankId,
        idempotencyKey: `rehearsal-rv1-return-${stamp}`,
      });
      if (returned.ok) fail("returning a CLEARED cheque was ACCEPTED, but the pilot blocks that door server-side");
      expectEqual(returned.errorCode, "CLEARED_CHEQUE_RETURN_PILOT_DISABLED", "the cleared-cheque return's refusal code");

      // UNCHANGED, as far as this case reads: the same events (none added, none reversed), the clearing still POSTED with its
      // lines intact, the debt still settled, the cheque still CLEARED, the FAILED outbox list identical to its pre-refusal read.
      const postReturnEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", { orgId, limit: 200 });
      const postReturnEventIds = (postReturnEvents ?? []).map((event) => String(event._id)).sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(postReturnEventIds) !== JSON.stringify(preReturnEventIds)) {
        fail("the refused cheque return changed the set of accounting events");
      }
      const stillPosted = await eventAndJournal({
        orgId, ownerMust, sourceType: "collectionPayments", sourceId: paymentId, eventType: "COLLECTION_PAYMENT",
      });
      expectEqual(String(stillPosted.entry._id), String(cleared.entry._id), "the clearing's journal entry after the refused return");
      expectEqual(stillPosted.entry.status, "POSTED", "the clearing entry's status after the refused return");
      const linesAfter = stillPosted.lines
        .map((l) => `${keyOf.get(String(l.accountId))}|${l.debitMinor}|${l.creditMinor}`)
        .sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(linesAfter) !== JSON.stringify(clearingLineShape)) {
        fail("the clearing entry's lines changed across the refused return");
      }
      const unchangedDebt = await findReceivable({ orgId, ownerMust, receivableId });
      expectEqual(unchangedDebt.outstandingAmount, 0, "outstanding on the receivable after the refused cheque return");
      expectEqual(unchangedDebt.status, "PAID", "receivable status after the refused cheque return");

      const chequePage = await ownerMust("query", "collections:listCheques", {
        orgId,
        paginationOpts: { numItems: 100, cursor: null },
      });
      const mine = (chequePage?.page ?? []).find((c) => String(c._id) === String(chequeId));
      if (!mine) fail("the cheque is no longer listed after the refused return");
      expectEqual(mine.status, "CLEARED", "cheque status after the refused return");

      const failedOutbox = await ownerMust("query", "accountingOutbox:listPending", {
        orgId,
        status: "FAILED",
        limit: 200,
      });
      const postReturnFailedIds = (failedOutbox ?? []).map((row) => String(row._id)).sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(postReturnFailedIds) !== JSON.stringify(preReturnFailedIds)) {
        fail(`the refused return changed the FAILED accounting outbox (before ${preReturnFailedIds.length}, after ${postReturnFailedIds.length})`);
      }

      return {
        chequeId: String(chequeId),
        paymentId: String(paymentId),
        currency: denom.currency,
        chequeStatusAfterRefusedReturn: mine.status ?? null,
        refusalCode: returned.errorCode,
        clearing: { entryId: String(cleared.entry._id), statusAfterRefusedReturn: stillPosted.entry.status, linesIntact: true },
        receivable: { outstandingAfterClear: settled.outstandingAmount, outstandingAfterRefusedReturn: unchangedDebt.outstandingAmount, statusAfterRefusedReturn: unchangedDebt.status },
        commandsExercised: ["collections.clearCheque", "collections.returnClearedCheque"],
      };
    }
  );

  // ── SR1 — a SOURCED car is sold as the supplier's AGENT, never as stock ────
  //
  // ACC-1: the dealership never owns a consigned vehicle, so its economics are
  // agent-sale economics. The only revenue is the spread over the supplier's
  // entitlement; the sale price is never revenue, the supplier's cost is never
  // COGS, and nothing ever sat in inventory to be relieved. Posting it as an
  // owned sale reaches the same bottom line — which is exactly why it goes
  // unnoticed — while overstating revenue by the entire price of the car.
  //
  // The assertion reads the journal the sale ACTUALLY posted and checks every
  // line against the chart by system key: commission revenue for the margin,
  // AP-Suppliers for the entitlement, and NO line on sales revenue, COGS or
  // vehicle inventory. A rule that had quietly fallen through to the owned
  // branch would fail all three.
  await recordCase(
    results,
    "SR1",
    "a consigned sale posts commission on the spread and touches neither sales revenue, COGS nor inventory",
    async () => {
      const stamp = Date.now().toString(36);
      const vin = `RHSSR1${stamp.replace(/[ioq]/g, "z").toUpperCase()}`.padEnd(17, "0").slice(0, 17);
      // SCRUM-868 P2: a consignment supplier is a master record, named by id; the server writes the name.
      const sr1Supplier = await ownerMust("mutation", "suppliers:create", {
        orgId,
        idempotencyKey: `rehearsal-sr1-supplier-${stamp}`,
        displayName: `Rehearsal Supplier ${stamp}`,
      });
      const vehicleId = await ownerMust("mutation", "vehicles:create", {
        orgId,
        vin,
        make: "Toyota",
        model: "Camry-sr1",
        year: 2022,
        mileage: 800,
        color: "Blue",
        fuelType: "Gasoline",
        transmission: "Automatic",
        sellingPrice: 22000,
        sourceType: "SOURCED",
        sourcedSupplierId: sr1Supplier.supplierId,
        status: "AVAILABLE",
        // The supplier's ENTITLEMENT — what he is owed for the car. It is
        // `sourceCost`, not `purchasePrice`, and the product refuses the wrong
        // field by name: these were never the dealership's goods, so there is
        // no purchase, and the two numbers are kept apart on purpose.
        sourceCost: 15000,
        idempotencyKey: `rehearsal-sr1-vehicle-${stamp}`,
      });
      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `sr1-${stamp}`,
      });
      const me = await ownerMust("query", "users:getMe", {});
      if (!me?._id) fail("users:getMe returned no user for the OWNER token — the sale has no salesperson to name");

      // SCRUM-802 (owner ruling, Option A): a cash sale completes only when its full price is held as a deposit,
      // so the customer's full payment is recorded as a deposit on the quote before the sale is completed.
      const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
        orgId, customerId, vehicleId, mode: "CASH", vehiclePrice: 22000, downPayment: 0, termMonths: 0,
      });
      await ownerMust("mutation", "deposits:create", {
        orgId, quoteId, amount: 22000, method: "CASH", idempotencyKey: `rehearsal-sr1-deposit-${stamp}`,
      });
      // The journal window opens AFTER the deposit, so it holds only what completing the sale posted: a sale that
      // posts nothing must still read as "no journal entry", not be hidden behind the deposit's own entries.
      const entriesBefore = await allJournalEntries({ orgId, ownerMust });
      const saleId = await ownerMust("mutation", "sales:create", {
        orgId,
        quoteId,
        vehicleId,
        customerId,
        salespersonId: me._id,
        salePrice: 22000,
        saleDate: Date.now(),
        status: "COMPLETED",
        financingType: "CASH",
        idempotencyKey: `rehearsal-sr1-sale-${stamp}`,
      });

      // The journal this sale posted, found through its accounting event
      // rather than by assuming it is the newest entry.
      const events = await ownerMust("query", "accountingLedger:listAccountingEvents", {
        orgId,
        sourceType: "sales",
        sourceId: String(saleId),
        limit: 50,
      });
      const completed = (events ?? []).filter((e) => e.eventType === "SALE_COMPLETED");
      expectEqual(completed.length, 1, "SALE_COMPLETED accounting events for this sale");

      const entriesAfter = await allJournalEntries({ orgId, ownerMust });
      const newEntries = (entriesAfter ?? []).filter(
        (e) => !(entriesBefore ?? []).some((b) => String(b._id) === String(e._id))
      );
      if (newEntries.length === 0) {
        fail("the consigned sale posted NO journal entry — the supplier is owed money the books do not record");
      }

      // Resolve every line to its system key through the chart.
      const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
      const keyOf = new Map((chart ?? []).map((a) => [String(a._id), a.systemKey ?? a.code ?? "?"]));
      const totals = {};
      let linesRead = 0;
      for (const entry of newEntries) {
        const detail = await ownerMust("query", "accountingLedger:getJournalEntry", {
          orgId,
          journalEntryId: entry._id,
        });
        for (const l of detail?.lines ?? []) {
          linesRead += 1;
          const key = keyOf.get(String(l.accountId)) ?? "?";
          const t = totals[key] ?? { debit: 0, credit: 0 };
          t.debit += l.debitMinor ?? 0;
          t.credit += l.creditMinor ?? 0;
          totals[key] = t;
        }
      }

      const commission = totals.CONSIGNMENT_COMMISSION_REVENUE ?? { debit: 0, credit: 0 };
      const supplier = totals.ACCOUNTS_PAYABLE_SUPPLIERS ?? { debit: 0, credit: 0 };
      if (commission.credit <= 0) {
        fail(`no commission revenue was credited for a consigned sale: ${JSON.stringify(totals).slice(0, 400)}`);
      }
      // Scale derived from the commission the product posted, sanity-checked
      // the same way RC1 does it, so the assertion is about the RATIO of
      // margin to entitlement and not about the dealership's decimal places.
      const scale = commission.credit / 7000;
      if (![1, 10, 100, 1000].includes(scale)) {
        fail(
          `commission credited (${commission.credit} minor) is not the 7,000 spread at any sane scale — ` +
            `the margin was measured wrongly, not merely in different units`
        );
      }
      expectEqual(commission.credit, 7000 * scale, `commission revenue = sale price − entitlement (scale ${scale})`);
      expectEqual(supplier.credit, 15000 * scale, `AP-Suppliers credited for the supplier's entitlement (scale ${scale})`);

      // The three lines that would mean the car was posted as the dealership's.
      for (const forbidden of ["SALES_REVENUE", "COST_OF_VEHICLES_SOLD", "VEHICLE_INVENTORY"]) {
        const t = totals[forbidden];
        if (t && (t.debit !== 0 || t.credit !== 0)) {
          fail(
            `${forbidden} was touched (${JSON.stringify(t)}) on a CONSIGNED sale — the car was posted as ` +
              `dealership stock, overstating revenue by the price of the vehicle`
          );
        }
      }

      return {
        saleId: String(saleId),
        vehicleId: String(vehicleId),
        minorUnitScale: scale,
        journalEntriesPosted: newEntries.length,
        journalLinesRead: linesRead,
        commissionRevenueMinor: commission.credit,
        supplierPayableMinor: supplier.credit,
        forbiddenAccountsTouched: [],
        commandsExercised: ["vehicles.create (SOURCED)", "quotes.saveQuote", "deposits.create", "sales.create"],
      };
    }
  );

  // Share only the public fixture and invoice lookup. The independent
  // financial expectations remain literal in each certification row.
  async function createOwnedCashCertificationQuote(caseId, customerTag) {
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const vin = `RHS486${uuid().replace(/-/g, "").slice(0, 11)}`.toUpperCase();
    const customerId = await ownerMust("mutation", "customers:create", {
      orgId, firstName: "Certification", lastName: `${customerTag}-${stamp}`,
    });
    const vehicleId = await createVehicleForRehearsal(ownerMust, {
      orgId, vin, make: "Toyota", model: "Camry-486", year: 2022,
      mileage: 800, color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
      sellingPrice: 12_500, sourceType: "STOCK", status: "AVAILABLE",
      purchasePrice: 10_000, purchasePaymentMethod: "CASH",
      idempotencyKey: `rehearsal-${caseId.toLowerCase()}-vehicle-${stamp}`,
    });
    const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
      orgId, customerId, vehicleId, mode: "CASH", vehiclePrice: 12_500,
      downPayment: 0, termMonths: 0,
    });
    return { stamp, customerId, vehicleId, quoteId };
  }

  async function requireOwnedCashSaleInvoice({
    caseId, saleId, sale, customerId, expectedStatus, expectedOutstandingMinor,
  }) {
    // Search the tenant, not just this customer: a second invoice for the
    // same sale under another customer is still a double collection claim.
    const receivables = await ownerMust("query", "subledger:listReceivables", { orgId, limit: 200 });
    if (!Array.isArray(receivables) || receivables.length >= 200) {
      unproven(`${caseId} tenant invoice listing is absent or truncated`);
    }
    const invoices = receivables.filter((r) => r.sourceType === "sales" && String(r.sourceId) === String(saleId));
    expectEqual(invoices.length, 1, `${caseId} exactly one customer invoice for this sale`);
    const invoice = invoices[0];
    expectEqual(String(invoice._id), String(sale.canonicalReceivableDocumentId), `${caseId} sale invoice pointer`);
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["customerId", String(customerId)],
      ["documentType", "INVOICE"], ["payerType", "CUSTOMER"],
      ["currency", "JOD"], ["scale", 3], ["status", expectedStatus],
      ["originalAmountMinor", 12_500_000],
    ]) {
      expectEqual(field.endsWith("Id") ? String(invoice[field]) : invoice[field], expected, `${caseId} invoice ${field}`);
    }
    const invoiceBalance = await ownerMust("query", "subledger:getReceivableBalance", {
      orgId, receivableDocumentId: invoice._id,
    });
    expectEqual(String(invoiceBalance?.doc?._id), String(invoice._id), `${caseId} collectible invoice identity`);
    expectEqual(invoiceBalance?.outstandingMinor, expectedOutstandingMinor, `${caseId} invoice outstanding`);
    return invoice;
  }

  async function completeOwnedCashCertificationSale({
    caseId, quoteId, vehicleId, customerId, salespersonId, stamp,
    fromDate, toDate, monthBoundaryDescription,
  }) {
    const saleId = await ownerMust("mutation", "sales:create", {
      orgId, quoteId, vehicleId, customerId, salespersonId,
      salePrice: 12_500, saleDate: Date.now(), status: "COMPLETED",
      idempotencyKey: `rehearsal-${caseId.toLowerCase()}-sale-${stamp}`,
    });
    if (Date.now() > toDate || Date.now() < fromDate) {
      unproven(`${caseId} crossed its UTC accounting month during ${monthBoundaryDescription}`);
    }
    const sale = await ownerMust("query", "sales:get", { orgId, saleId });
    expectEqual(sale?.status, "COMPLETED", `${caseId} public sale state`);
    if (!sale?.canonicalReceivableDocumentId) fail(`${caseId} sale has no canonical customer invoice`);
    return { saleId, sale };
  }

  // SCRUM-486 owned CASH / no deposit. Unlike SR1 this follows the public
  // quote path and uses the same literal facts as the harness matrix row.
  // Its preview readbacks certify only this row at the SHA actually rehearsed;
  // each additional matrix row needs its own cloud execution.
  // SCRUM-486 owner rulings c21356, c21360 and c21364: owned stock uses the
  // full sale price as revenue and releases its capitalized acquisition cost.
  await recordCase(results, "M486C1", "SCRUM-486 c21356/c21360/c21364: owned cash sale paid in full by deposit posts and reports the literal 12,500 / 10,000 JOD economics", async () => {
    const denom = await orgDenomination({ orgId, ownerMust });
    if (denom.currency !== "JOD" || denom.decimals !== 3) {
      unproven("M486C1 requires the certified JOD denomination and three minor-unit decimals");
    }
    const monthStart = new Date();
    const fromDate = Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), 1);
    const toDate = Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0, 23, 59, 59, 999);
    const reportArgs = { orgId, fromDate, toDate };
    const openingBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const { stamp, customerId, vehicleId, quoteId } =
      await createOwnedCashCertificationQuote("M486C1", "cash");
    const me = await ownerMust("query", "users:getMe", {});
    if (!me?._id) unproven("M486C1 has no authenticated salesperson identity");
    // SCRUM-802 (owner ruling, Option A): the pilot cash procedure is "pay the full price by deposit first, then
    // complete". The deposit is recorded before the "before" readings so the deltas below isolate the completion.
    const depositId = await ownerMust("mutation", "deposits:create", {
      orgId, quoteId, amount: 12_500, method: "CASH",
      idempotencyKey: `rehearsal-m486c1-deposit-${stamp}`,
    });
    const beforeBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const beforeIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const { saleId, sale } = await completeOwnedCashCertificationSale({
      caseId: "M486C1", quoteId, vehicleId, customerId, salespersonId: me._id,
      stamp, fromDate, toDate, monthBoundaryDescription: "acquisition and sale",
    });
    await requireOwnedCashSaleInvoice({
      caseId: "M486C1", saleId, sale, customerId,
      expectedStatus: "PAID", expectedOutstandingMinor: 0,
    });
    const appliedDeposit = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(appliedDeposit.status, "APPLIED", "M486C1 the full-price deposit is applied to the sale");
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const keyOf = new Map((chart ?? []).map((a) => [String(a._id), a.systemKey ?? a.code ?? "?"]));
    const codeOf = new Map((chart ?? []).map((a) => [a.systemKey, a.code]));
    const expectedCodes = [
      ["CASH_ON_HAND", "1100"],
      ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "1200"], ["SALES_REVENUE", "4100"],
      ["COST_OF_VEHICLES_SOLD", "5100"], ["VEHICLE_INVENTORY", "1400"],
    ];
    for (const [key, code] of expectedCodes) expectEqual(codeOf.get(key), code, `M486C1 chart code ${key}`);
    const acquisition = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicles", sourceId: vehicleId, eventType: "VEHICLE_ACQUIRED",
    });
    expectExactLines(acquisition.lines, keyOf, [
      { key: "VEHICLE_INVENTORY", debitMinor: 10_000_000 },
      { key: "CASH_ON_HAND", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C1 owned vehicle acquisition" });
    for (const line of acquisition.lines) {
      expectEqual(String(line.vehicleId), String(vehicleId), "M486C1 acquisition vehicle dimension");
    }
    const posted = await eventAndJournal({
      orgId, ownerMust, sourceType: "sales", sourceId: saleId, eventType: "SALE_COMPLETED",
    });
    expectExactLines(posted.lines, keyOf, [
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", debitMinor: 12_500_000 },
      { key: "SALES_REVENUE", creditMinor: 12_500_000 },
      { key: "COST_OF_VEHICLES_SOLD", debitMinor: 10_000_000 },
      { key: "VEHICLE_INVENTORY", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C1 owned cash journal" });
    // The posting rule gives the customer dimension to AR and revenue. COGS
    // and inventory carry vehicleId instead, so checking every line would
    // reject a valid product posting.
    const receivedC1 = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_RECEIVED",
    });
    expectExactLines(receivedC1.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 12_500_000 },
      { key: "CUSTOMER_DEPOSITS_LIABILITY", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C1 deposit receipt", customerId });
    const applicationC1 = await eventAndJournal({
      orgId, ownerMust, sourceType: "depositApplications", sourceId: `${depositId}:${vehicleId}`,
      eventType: "DEPOSIT_APPLIED",
    });
    expectExactLines(applicationC1.lines, keyOf, [
      { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: 12_500_000 },
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C1 deposit application", customerId });
    for (const key of ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "SALES_REVENUE"]) {
      const line = posted.lines.find((l) => keyOf.get(String(l.accountId)) === key);
      expectEqual(String(line?.customerId), String(customerId), `M486C1 ${key} customer dimension`);
      expectEqual(String(line?.salespersonId), String(me._id), `M486C1 ${key} salesperson dimension`);
    }
    for (const key of [
      "ACCOUNTS_RECEIVABLE_CUSTOMERS", "SALES_REVENUE",
      "COST_OF_VEHICLES_SOLD", "VEHICLE_INVENTORY",
    ]) {
      const line = posted.lines.find((l) => keyOf.get(String(l.accountId)) === key);
      expectEqual(String(line?.vehicleId), String(vehicleId), `M486C1 ${key} vehicle dimension`);
    }
    const afterBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const afterIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const byKey = (report) => new Map((report?.rows ?? []).filter((r) => r.currency === "JOD")
      .map((r) => [keyOf.get(String(r.accountId)), r.netMinor]));
    const before = byKey(beforeBalance);
    const after = byKey(afterBalance);
    const opening = byKey(openingBalance);
    expectEqual((before.get("VEHICLE_INVENTORY") ?? 0) - (opening.get("VEHICLE_INVENTORY") ?? 0),
      10_000_000, "M486C1 public inventory capitalized before sale");
    expectEqual((after.get("VEHICLE_INVENTORY") ?? 0) - (opening.get("VEHICLE_INVENTORY") ?? 0),
      0, "M486C1 public inventory cleared after sale");
    for (const [key, delta] of [
      // The sale debits the receivable 12,500 and the deposit application credits it 12,500: net zero.
      ["ACCOUNTS_RECEIVABLE_CUSTOMERS", 0],
      ["CUSTOMER_DEPOSITS_LIABILITY", -12_500_000],
      ["CASH_ON_HAND", 0],
      ["SALES_REVENUE", 12_500_000],
      ["COST_OF_VEHICLES_SOLD", 10_000_000],
      ["VEHICLE_INVENTORY", -10_000_000],
    ]) {
      expectEqual((after.get(key) ?? 0) - (before.get(key) ?? 0), delta, `M486C1 public trial balance ${key}`);
      const row = (afterBalance?.rows ?? []).find((r) => keyOf.get(String(r.accountId)) === key && r.currency === "JOD");
      if (delta !== 0 || row) expectEqual(row?.code, codeOf.get(key), `M486C1 public trial balance code ${key}`);
    }
    const incomeRowTotal = (report, rows, code) => (report?.[rows] ?? [])
      .filter((r) => r.currency === "JOD" && r.code === code)
      .reduce((sum, r) => sum + r.netMinor, 0);
    expectEqual(
      incomeRowTotal(afterIncome, "revenueRows", "4100") - incomeRowTotal(beforeIncome, "revenueRows", "4100"),
      12_500_000, "M486C1 public income revenue row 4100",
    );
    expectEqual(
      incomeRowTotal(afterIncome, "cogsRows", "5100") - incomeRowTotal(beforeIncome, "cogsRows", "5100"),
      10_000_000, "M486C1 public income COGS row 5100",
    );
    for (const [field, delta] of [
      ["totalRevenue", 12_500_000], ["totalCogs", 10_000_000],
      ["grossProfit", 2_500_000], ["netIncome", 2_500_000],
    ]) {
      expectEqual(afterIncome?.[field] - beforeIncome?.[field], delta, `M486C1 public income ${field}`);
    }
    return { saleId: String(saleId), currency: "JOD", saleMinor: 12_500_000,
      costMinor: 10_000_000, grossProfitMinor: 2_500_000,
      journalEntryId: String(posted.entry._id), commandsExercised: ["quotes.saveQuote", "deposits.create", "sales.create"],
      reportsRead: ["accountingReports.trialBalance", "accountingReports.incomeStatement"] };
  });

  // SCRUM-486 owned CASH / held deposit applied at completion. This row uses
  // the product's public quote, deposit and sale paths, then checks the
  // original invoice and the actual liability-to-receivable journal.
  await recordCase(results, "M486C2", "SCRUM-486: owned cash sale applies the full 12,500 JOD held deposit to receivable, never revenue", async () => {
    const { fromDate, toDate, reportArgs } = await ownedCashJodWindow({ caseId: "M486C2", orgId, ownerMust });
    const { stamp, customerId, vehicleId, quoteId } =
      await createOwnedCashCertificationQuote("M486C2", "applied");
    const openingBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const openingIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const depositId = await ownerMust("mutation", "deposits:create", {
      orgId, quoteId, amount: 12_500, method: "CASH",
      idempotencyKey: `rehearsal-m486c2-deposit-${stamp}`,
    });
    const held = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(held.status, "HELD", "M486C2 deposit is held before sale");
    expectEqual(held.amountMinor, 12_500_000, "M486C2 held deposit amount");
    if (!held.canonicalPaymentId) fail("M486C2 held deposit has no canonical payment");
    const heldPaymentBalance = await ownerMust("query", "subledger:getPaymentBalance", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    const heldPayment = heldPaymentBalance?.payment;
    if (!heldPayment) fail("M486C2 held deposit canonical payment is missing");
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["direction", "IN"], ["payerType", "CUSTOMER"],
      ["customerId", String(customerId)], ["amountMinor", 12_500_000],
      ["currency", "JOD"], ["scale", 3], ["method", "CASH"], ["status", "SETTLED"],
      ["idempotencyKey", `deposit_received_${depositId}`],
      ["externalReference", `Deposit ${depositId}`],
    ]) expectEqual(field.endsWith("Id") ? String(heldPayment[field]) : heldPayment[field], expected,
      `M486C2 held canonical payment ${field}`);
    const heldPaymentAllocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectEqual(heldPaymentAllocations?.length, 0, "M486C2 held payment has no allocations");
    expectEqual(heldPaymentBalance.unappliedMinor, 12_500_000, "M486C2 held payment remains unapplied");
    const me = await ownerMust("query", "users:getMe", {});
    if (!me?._id) unproven("M486C2 has no authenticated salesperson identity");
    const heldBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const heldIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const { saleId, sale } = await completeOwnedCashCertificationSale({
      caseId: "M486C2", quoteId, vehicleId, customerId, salespersonId: me._id,
      stamp, fromDate, toDate, monthBoundaryDescription: "deposit and sale",
    });
    const applied = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(applied.status, "APPLIED", "M486C2 deposit applied to sale");
    const invoice = await requireOwnedCashSaleInvoice({
      caseId: "M486C2", saleId, sale, customerId,
      expectedStatus: "PAID", expectedOutstandingMinor: 0,
    });
    const allocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, receivableDocumentId: invoice._id,
    });
    expectEqual(allocations?.length, 1, "M486C2 exactly one payment allocation for sale invoice");
    const activeAllocations = (allocations ?? []).filter((row) => row.status === "ACTIVE");
    expectEqual(activeAllocations.length, 1, "M486C2 exactly one active payment allocation");
    const allocation = activeAllocations[0];
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["receivableDocumentId", String(invoice._id)],
      ["amountMinor", 12_500_000], ["currency", "JOD"], ["scale", 3],
    ]) expectEqual(field.endsWith("Id") ? String(allocation[field]) : allocation[field], expected,
      `M486C2 payment allocation ${field}`);
    if (!allocation.paymentId) fail("M486C2 payment allocation has no canonical payment");
    expectEqual(String(allocation.paymentId), String(held.canonicalPaymentId),
      "M486C2 sale allocation consumes held deposit payment");
    const paymentAllocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectEqual(paymentAllocations?.length, 1, "M486C2 held payment has exactly one sale allocation");
    const paymentAllocation = paymentAllocations[0];
    expectEqual(paymentAllocation.status, "ACTIVE", "M486C2 held payment allocation is active");
    expectEqual(String(paymentAllocation.paymentId), String(held.canonicalPaymentId),
      "M486C2 payment-side allocation belongs to held payment");
    expectEqual(String(paymentAllocation.receivableDocumentId), String(invoice._id),
      "M486C2 payment-side allocation belongs to sale invoice");
    expectEqual(paymentAllocation.amountMinor, 12_500_000,
      "M486C2 payment-side allocation consumes exactly the deposit");
    const paymentBalance = await ownerMust("query", "subledger:getPaymentBalance", {
      orgId, paymentId: allocation.paymentId,
    });
    const payment = paymentBalance?.payment;
    if (!payment) fail("M486C2 payment allocation has no canonical payment");
    expectEqual(String(payment._id), String(allocation.paymentId), "M486C2 allocated canonical payment identity");
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["direction", "IN"], ["payerType", "CUSTOMER"],
      ["customerId", String(customerId)], ["amountMinor", 12_500_000],
      ["currency", "JOD"], ["scale", 3], ["method", "CASH"], ["status", "SETTLED"],
      ["idempotencyKey", `deposit_received_${depositId}`],
      ["externalReference", `Deposit ${depositId}`],
    ]) expectEqual(field.endsWith("Id") ? String(payment[field]) : payment[field], expected,
      `M486C2 canonical payment ${field}`);
    expectEqual(paymentBalance.unappliedMinor, 0, "M486C2 canonical payment fully allocated");
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const keyOf = new Map((chart ?? []).map((a) => [String(a._id), a.systemKey ?? a.code ?? "?"]));
    const codeOf = new Map((chart ?? []).map((a) => [a.systemKey, a.code]));
    for (const [key, code] of [
      ["CASH_ON_HAND", "1100"], ["CUSTOMER_DEPOSITS_LIABILITY", "2100"],
      ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "1200"], ["SALES_REVENUE", "4100"],
      ["COST_OF_VEHICLES_SOLD", "5100"], ["VEHICLE_INVENTORY", "1400"],
    ]) expectEqual(codeOf.get(key), code, `M486C2 chart code ${key}`);
    const acquisition = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicles", sourceId: vehicleId, eventType: "VEHICLE_ACQUIRED",
    });
    expectExactLines(acquisition.lines, keyOf, [
      { key: "VEHICLE_INVENTORY", debitMinor: 10_000_000 },
      { key: "CASH_ON_HAND", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C2 owned vehicle acquisition" });
    const received = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_RECEIVED",
    });
    expectExactLines(received.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 12_500_000 },
      { key: "CUSTOMER_DEPOSITS_LIABILITY", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C2 deposit receipt", customerId });
    const application = await eventAndJournal({
      orgId, ownerMust, sourceType: "depositApplications", sourceId: `${depositId}:${vehicleId}`,
      eventType: "DEPOSIT_APPLIED",
    });
    expectExactLines(application.lines, keyOf, [
      { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: 12_500_000 },
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C2 deposit application", customerId });
    const posted = await eventAndJournal({
      orgId, ownerMust, sourceType: "sales", sourceId: saleId, eventType: "SALE_COMPLETED",
    });
    expectExactLines(posted.lines, keyOf, [
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", debitMinor: 12_500_000 },
      { key: "SALES_REVENUE", creditMinor: 12_500_000 },
      { key: "COST_OF_VEHICLES_SOLD", debitMinor: 10_000_000 },
      { key: "VEHICLE_INVENTORY", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C2 owned cash sale" });
    const afterBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const afterIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const net = (report, key) => (report?.rows ?? [])
      .filter((r) => r.currency === "JOD" && keyOf.get(String(r.accountId)) === key)
      .reduce((sum, r) => sum + r.netMinor, 0);
    expectEqual(net(heldBalance, "CASH_ON_HAND") - net(openingBalance, "CASH_ON_HAND"),
      12_500_000, "M486C2 public cash includes deposit receipt while held");
    expectEqual(net(heldBalance, "CUSTOMER_DEPOSITS_LIABILITY") - net(openingBalance, "CUSTOMER_DEPOSITS_LIABILITY"),
      12_500_000, "M486C2 public liability includes deposit receipt while held");
    expectEqual(net(heldBalance, "ACCOUNTS_RECEIVABLE_CUSTOMERS") - net(openingBalance, "ACCOUNTS_RECEIVABLE_CUSTOMERS"),
      0, "M486C2 public receivable unchanged by held deposit");
    expectEqual(net(afterBalance, "CASH_ON_HAND") - net(openingBalance, "CASH_ON_HAND"),
      12_500_000, "M486C2 public cash remains after deposit application");
    expectEqual(net(afterBalance, "CUSTOMER_DEPOSITS_LIABILITY") - net(openingBalance, "CUSTOMER_DEPOSITS_LIABILITY"),
      0, "M486C2 public liability discharged after deposit application");
    expectEqual(net(afterBalance, "ACCOUNTS_RECEIVABLE_CUSTOMERS") - net(openingBalance, "ACCOUNTS_RECEIVABLE_CUSTOMERS"),
      0, "M486C2 public receivable after deposit application (sale debit and deposit credit net to zero)");
    for (const field of [
      "totalRevenue", "totalCogs", "grossProfit", "totalExpenses",
      "totalOtherIncome", "totalOtherExpenses", "netIncome",
    ]) {
      if (!Number.isFinite(openingIncome?.[field]) || !Number.isFinite(heldIncome?.[field])) {
        fail(`M486C2 public income ${field} is unavailable while deposit is held`);
      }
      expectEqual(heldIncome[field], openingIncome[field], `M486C2 held deposit never changes public income ${field}`);
    }
    for (const bucket of ["revenueRows", "cogsRows", "expenseRows", "otherIncomeRows", "otherExpenseRows"]) {
      if (!Array.isArray(openingIncome?.[bucket]) || !Array.isArray(heldIncome?.[bucket])) {
        fail(`M486C2 public income ${bucket} is unavailable while deposit is held`);
      }
      const rows = (report) => JSON.stringify(report[bucket].map((row) =>
        [String(row.accountId), row.currency, row.netMinor]));
      expectEqual(rows(heldIncome), rows(openingIncome), `M486C2 held deposit never changes public income ${bucket}`);
    }
    for (const [key, delta] of [
      ["CUSTOMER_DEPOSITS_LIABILITY", -12_500_000],
      ["ACCOUNTS_RECEIVABLE_CUSTOMERS", 0],
      ["SALES_REVENUE", 12_500_000], ["COST_OF_VEHICLES_SOLD", 10_000_000],
      ["VEHICLE_INVENTORY", -10_000_000],
    ]) expectEqual(net(afterBalance, key) - net(heldBalance, key), delta, `M486C2 trial balance ${key}`);
    for (const [field, delta] of [
      ["totalRevenue", 12_500_000], ["totalCogs", 10_000_000],
      ["grossProfit", 2_500_000], ["netIncome", 2_500_000],
    ]) expectEqual(afterIncome?.[field] - heldIncome?.[field], delta, `M486C2 public income ${field}`);
    const incomeRowTotal = (report, rows, code) => (report?.[rows] ?? [])
      .filter((row) => row.currency === "JOD" && row.code === code)
      .reduce((sum, row) => sum + row.netMinor, 0);
    expectEqual(incomeRowTotal(afterIncome, "revenueRows", "4100") - incomeRowTotal(heldIncome, "revenueRows", "4100"),
      12_500_000, "M486C2 public income revenue row 4100");
    expectEqual(incomeRowTotal(afterIncome, "cogsRows", "5100") - incomeRowTotal(heldIncome, "cogsRows", "5100"),
      10_000_000, "M486C2 public income COGS row 5100");
    return { saleId: String(saleId), depositId: String(depositId), currency: "JOD",
      appliedMinor: 12_500_000, outstandingMinor: 0,
      commandsExercised: ["quotes.saveQuote", "deposits.create", "sales.create"],
      reportsRead: ["accountingReports.trialBalance", "accountingReports.incomeStatement",
        "subledger.listAllocations", "subledger.getPaymentBalance"] };
  });

  // SCRUM-486 owned CASH quote: return the held 200 JOD before a sale exists.
  // The acquisition is the baseline, so only the deposit movements may
  // change cash or its liability. A separate manager resolves the money.
  await recordCase(results, "M486C3", "SCRUM-486: an owned cash quote's held deposit is refunded without sale income", async () => {
    const { fromDate, toDate, reportArgs } = await ownedCashJodWindow({ caseId: "M486C3", orgId, ownerMust });
    const { stamp, customerId, vehicleId, quoteId } =
      await createOwnedCashCertificationQuote("M486C3", "refunded");
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const keyOf = new Map((chart ?? []).map((a) => [String(a._id), a.systemKey ?? a.code ?? "?"]));
    const net = (report, key) => (report?.rows ?? [])
      .filter((row) => row.currency === "JOD" && keyOf.get(String(row.accountId)) === key)
      .reduce((sum, row) => sum + row.netMinor, 0);
    const acquisition = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicles", sourceId: vehicleId, eventType: "VEHICLE_ACQUIRED",
    });
    expectExactLines(acquisition.lines, keyOf, [
      { key: "VEHICLE_INVENTORY", debitMinor: 10_000_000 },
      { key: "CASH_ON_HAND", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C3 owned vehicle acquisition" });
    const openingBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const openingIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const operationalArgs = { orgId, startDate: fromDate, endDate: toDate };
    const expectSameIncomeRows = (actual, baseline, checkpoint) => {
      for (const bucket of ["revenueRows", "cogsRows", "expenseRows", "otherIncomeRows", "otherExpenseRows"]) {
        if (!Array.isArray(actual?.[bucket]) || !Array.isArray(baseline?.[bucket])) {
          fail(`M486C3 public income ${bucket} is unavailable ${checkpoint}`);
        }
        const rows = (report) => JSON.stringify(report[bucket].map((row) => {
          if (!row || row.accountId == null || typeof row.currency !== "string" ||
              !Number.isFinite(row.netMinor)) {
            fail(`M486C3 public income ${bucket} has an invalid row ${checkpoint}`);
          }
          return [String(row.accountId), row.currency, row.netMinor];
        }));
        expectEqual(rows(actual), rows(baseline), `M486C3 ${checkpoint} income ${bucket}`);
      }
    };
    const openingOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    const openingEntries = await allJournalEntries({ orgId, ownerMust });
    const openingCollectionPayments = (await listCollectionPayments({ orgId, ownerMust }))
      .map((row) => ({ ...row }));
    const beforeReceivables = await ownerMust("query", "subledger:listReceivables", { orgId, limit: 200 });
    if (!Array.isArray(beforeReceivables) || beforeReceivables.length >= 200) {
      unproven("M486C3 tenant invoice listing is absent or truncated before refund");
    }
    const depositId = await ownerMust("mutation", "deposits:create", {
      orgId, quoteId, amount: 200, method: "CASH",
      idempotencyKey: `rehearsal-m486c3-deposit-${stamp}`,
    });
    const held = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(held.status, "HELD", "M486C3 deposit held before refund");
    expectEqual(held.amountMinor, 200_000, "M486C3 held deposit amount");
    if (!held.canonicalPaymentId) fail("M486C3 held deposit has no canonical payment");
    const heldPaymentId = String(held.canonicalPaymentId);
    const depositIdentity = { orgId, quoteId, vehicleId, customerId, depositId,
      paymentId: heldPaymentId };
    expectC3DepositIdentity(held, "held", depositIdentity);
    const incoming = await ownerMust("query", "subledger:getPaymentBalance", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectC3IncomingPayment(incoming?.payment, { orgId, customerId, depositId,
      paymentId: held.canonicalPaymentId });
    expectEqual(incoming?.unappliedMinor, 200_000, "M486C3 held payment remains unapplied");
    const heldAllocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectEqual(heldAllocations?.length, 0, "M486C3 held payment has no invoice allocation");
    const heldVehicle = await ownerMust("query", "vehicles:get", { orgId, vehicleId });
    expectEqual(heldVehicle?.status, "RESERVED", "M486C3 held deposit reserves the owned car");
    expectEqual(heldVehicle?.preHoldStatus, "AVAILABLE", "M486C3 hold remembers available stock");
    const heldBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const heldIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    expectSameIncomeRows(heldIncome, openingIncome, "held");
    const heldOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    expectSameOperationalProfit(openingOperational, heldOperational, "M486C3 held deposit");
    if (![openingBalance, heldBalance].every((report) => Array.isArray(report?.rows))) {
      fail("M486C3 public trial balance is unavailable before refund");
    }
    expectHeldDepositAccountDeltas(openingBalance, heldBalance, keyOf,
      "M486C3 held account/currency balances");
    const releaseArgs = {
      orgId, depositId, resolution: "REFUNDED", refundMethod: "CASH",
      idempotencyKey: `rehearsal-m486c3-refund-${stamp}`,
    };
    const creatorAttempt = await ownerCall("mutation", "deposits:release", releaseArgs);
    if (creatorAttempt.ok || !/Deposit creator cannot resolve/i.test(creatorAttempt.error)) {
      fail("M486C3 deposit creator was not refused by the segregation-of-duties rule");
    }
    const afterRefusal = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectC3DepositIdentity(afterRefusal, "refused", depositIdentity);
    expectEqual(afterRefusal.status, "HELD", "M486C3 refused creator cannot change deposit status");
    expectEqual(afterRefusal.releaseCount ?? 0, 0, "M486C3 refused creator cannot count a release");
    const afterRefusalVehicle = await ownerMust("query", "vehicles:get", { orgId, vehicleId });
    if (afterRefusalVehicle?.status !== "RESERVED" ||
        afterRefusalVehicle?.preHoldStatus !== "AVAILABLE") {
      fail("M486C3 refused creator cannot clear the vehicle hold");
    }
    const refusedEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", {
      orgId, sourceType: "deposits", sourceId: String(depositId), limit: 200,
    });
    expectEqual((refusedEvents ?? []).filter((e) => e.eventType === "DEPOSIT_REFUNDED").length,
      0, "M486C3 refused creator cannot post a refund event");
    const refusedBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const refusedIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    expectSameIncomeRows(refusedIncome, heldIncome, "refused");
    const refusedOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    expectSameOperationalProfit(heldOperational, refusedOperational, "M486C3 refused creator");
    expectSameAccountBalances(heldBalance, refusedBalance,
      "M486C3 refused creator cannot change account/currency balances");
    for (const field of ["totalRevenue", "totalCogs", "grossProfit", "totalExpenses",
      "totalOtherIncome", "totalOtherExpenses", "netIncome"]) {
      if (![openingIncome?.[field], heldIncome?.[field], refusedIncome?.[field]]
        .every(Number.isFinite)) fail(`M486C3 public income ${field} is unavailable`);
      expectEqual(refusedIncome[field], heldIncome[field],
        `M486C3 refused creator cannot change income ${field}`);
    }
    await resolverMust("mutation", "deposits:release", releaseArgs);
    if (Date.now() > toDate || Date.now() < fromDate) {
      unproven("M486C3 crossed its UTC accounting month during deposit refund");
    }
    const refunded = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectC3DepositIdentity(refunded, "refunded", depositIdentity);
    expectEqual(refunded.status, "REFUNDED", "M486C3 deposit is refunded");
    expectEqual(refunded.releasedAmountMinor, 200_000, "M486C3 released amount");
    expectEqual(refunded.refundedAmountMinor, 200_000, "M486C3 refunded amount");
    expectEqual(refunded.releaseCount, 1, "M486C3 one refund decision");
    const refundedVehicle = await ownerMust("query", "vehicles:get", { orgId, vehicleId });
    expectEqual(refundedVehicle?.status, "AVAILABLE", "M486C3 refund restores available stock");
    if (refundedVehicle?.preHoldStatus != null) {
      fail("M486C3 refund left a stale vehicle pre-hold status");
    }
    const incomingAfterRefund = await ownerMust("query", "subledger:getPaymentBalance", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectC3IncomingPayment(incomingAfterRefund?.payment, { orgId, customerId, depositId,
      paymentId: held.canonicalPaymentId });
    expectEqual(incomingAfterRefund?.unappliedMinor, 200_000,
      "M486C3 refund does not allocate the incoming deposit payment");
    const refundAllocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, paymentId: held.canonicalPaymentId,
    });
    expectEqual(refundAllocations?.length, 0,
      "M486C3 refund creates no incoming payment allocation");
    const received = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_RECEIVED",
    });
    expectExactLines(received.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 200_000 },
      { key: "CUSTOMER_DEPOSITS_LIABILITY", creditMinor: 200_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C3 deposit receipt", customerId });
    expectC3DepositEventPayload(received.event, "receipt", { depositId, customerId });
    const refund = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_REFUNDED",
    });
    expectExactLines(refund.lines, keyOf, [
      { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: 200_000 },
      { key: "CASH_ON_HAND", creditMinor: 200_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C3 cash refund", customerId });
    expectC3DepositEventPayload(refund.event, "refund", { depositId, customerId });
    const depositEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", {
      orgId, sourceType: "deposits", sourceId: String(depositId), limit: 200,
    });
    if (!Array.isArray(depositEvents) || depositEvents.length >= 200) {
      unproven("M486C3 deposit event listing is absent or truncated");
    }
    expectEqual(JSON.stringify(depositEvents.map((event) => event.eventType)
      .sort((a, b) => a.localeCompare(b))),
      JSON.stringify(["DEPOSIT_RECEIVED", "DEPOSIT_REFUNDED"]),
      "M486C3 exactly the receipt and refund events, with no extra deposit posting");
    const finalEntries = await allJournalEntries({ orgId, ownerMust });
    expectOnlyJournalEntriesAdded(openingEntries, finalEntries,
      [received.entry._id, refund.entry._id], "M486C3 unexpected journal entries");
    const payments = await listCollectionPayments({ orgId, ownerMust });
    const { inbound, outbound } = expectC3CollectionPaymentCensus(openingCollectionPayments, payments);
    expectEqual(String(inbound.customerId), String(customerId),
      "M486C3 incoming collection payment customer");
    expectEqual(String(inbound.vehicleId), String(vehicleId),
      "M486C3 incoming collection payment vehicle");
    expectEqual(inbound.method, "CASH", "M486C3 incoming collection payment method");
    expectEqual(inbound.amount, 200, "M486C3 incoming collection payment major amount");
    expectEqual(inbound.status, "POSTED", "M486C3 incoming collection payment status");
    expectEqual(inbound.reference, `Deposit ${depositId}`, "M486C3 incoming collection payment reference");
    expectEqual(String(inbound.canonicalPaymentId), String(held.canonicalPaymentId),
      "M486C3 incoming collection payment canonical identity");
    expectEqual(String(outbound.customerId), String(customerId),
      "M486C3 refund collection payment customer");
    expectEqual(String(outbound.vehicleId), String(vehicleId),
      "M486C3 refund collection payment vehicle");
    expectEqual(outbound.method, "REFUND", "M486C3 refund collection payment method");
    expectEqual(outbound.reference, `Deposit refund ${depositId}`,
      "M486C3 refund collection payment reference");
    expectEqual(outbound.amount, 200, "M486C3 refund collection payment major amount");
    expectEqual(outbound.status, "POSTED", "M486C3 refund collection payment status");
    if (!outbound.canonicalPaymentId) fail("M486C3 refund has no canonical payment");
    const refundPayment = await ownerMust("query", "subledger:getPaymentBalance", {
      orgId, paymentId: outbound.canonicalPaymentId,
    });
    const refundCanonical = refundPayment?.payment;
    if (!refundCanonical) fail("M486C3 outbound refund canonical payment cannot be read");
    expectEqual(String(refundCanonical._id), String(outbound.canonicalPaymentId),
      "M486C3 outbound refund canonical payment identity");
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["direction", "OUT"], ["payerType", "CUSTOMER"],
      ["customerId", String(customerId)], ["method", "CASH"], ["amountMinor", 200_000],
      ["currency", "JOD"], ["scale", 3], ["status", "SETTLED"],
      ["idempotencyKey", `deposit_refund_${depositId}`],
      ["externalReference", `Deposit refund ${depositId}`],
    ]) expectEqual(field.endsWith("Id") ? String(refundCanonical[field]) : refundCanonical[field],
      expected, `M486C3 outbound canonical payment ${field}`);
    const outboundAllocations = await ownerMust("query", "subledger:listAllocations", {
      orgId, paymentId: outbound.canonicalPaymentId,
    });
    expectEqual(outboundAllocations?.length, 0, "M486C3 outbound payment has no allocations");
    const afterBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const afterIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    expectSameIncomeRows(afterIncome, openingIncome, "refunded");
    const afterOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    expectSameOperationalProfit(openingOperational, afterOperational, "M486C3 operational profit report");
    if (!Array.isArray(afterBalance?.rows)) fail("M486C3 public balance unavailable after refund");
    expectSameAccountBalances(openingBalance, afterBalance,
      "M486C3 refund returns every account/currency to its post-acquisition balance");
    for (const [key, heldDelta] of [
      ["CASH_ON_HAND", 200_000], ["CUSTOMER_DEPOSITS_LIABILITY", 200_000],
      ["ACCOUNTS_RECEIVABLE_CUSTOMERS", 0], ["SALES_REVENUE", 0], ["COST_OF_VEHICLES_SOLD", 0],
    ]) {
      expectEqual(net(heldBalance, key) - net(openingBalance, key), heldDelta, `M486C3 held balance ${key}`);
      expectEqual(net(afterBalance, key) - net(openingBalance, key), 0, `M486C3 refunded balance ${key}`);
    }
    for (const field of ["totalRevenue", "totalCogs", "grossProfit", "totalExpenses",
      "totalOtherIncome", "totalOtherExpenses", "netIncome"]) {
      if (!Number.isFinite(afterIncome?.[field])) {
        fail(`M486C3 refunded income ${field} is unavailable`);
      }
      expectEqual(heldIncome?.[field], openingIncome?.[field], `M486C3 held income ${field}`);
      expectEqual(afterIncome?.[field], openingIncome?.[field], `M486C3 refunded income ${field}`);
    }
    const afterReceivables = await ownerMust("query", "subledger:listReceivables", { orgId, limit: 200 });
    if (!Array.isArray(afterReceivables) || afterReceivables.length >= 200) {
      unproven("M486C3 tenant invoice listing is absent or truncated after refund");
    }
    const ordered = (rows) => JSON.stringify([...rows].sort((a, b) =>
      String(a._id).localeCompare(String(b._id))));
    if (ordered(afterReceivables) !== ordered(beforeReceivables)) {
      fail("M486C3 refund before sale must not create or modify a tenant receivable");
    }
    return { depositId: String(depositId), refundedMinor: 200_000,
      commandsExercised: ["quotes.saveQuote", "deposits.create", "deposits.release"],
      reportsRead: ["accountingReports.trialBalance", "accountingReports.incomeStatement",
        "reports.getProfitAndLoss", "subledger.getPaymentBalance", "subledger.listReceivables",
        "subledger.listAllocations", "vehicles.get", "collections.listPayments",
        "accountingLedger.listAccountingEvents", "accountingLedger.listJournalEntries",
        "chartOfAccounts.list"] };
  });

  // SCRUM-815 / SCRUM-486: a forfeited held deposit is other income on the
  // decision's posted journal date, not turnover on the original receipt date.
  await recordCase(results, "M486C4", "SCRUM-486: owned cash held deposit forfeiture reaches both income APIs", async () => {
    const { fromDate, toDate, reportArgs } = await ownedCashJodWindow({ caseId: "M486C4", orgId, ownerMust });
    const { stamp, customerId, vehicleId, quoteId } =
      await createOwnedCashCertificationQuote("M486C4", "forfeited");
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const keyOf = new Map((chart ?? []).map((account) =>
      [String(account._id), account.systemKey ?? account.code ?? "?"]));
    const openingEntries = await allJournalEntries({ orgId, ownerMust });
    const openingBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const openingIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const operationalArgs = { orgId, startDate: fromDate, endDate: toDate };
    const openingOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    const openingCollections = await listCollectionPayments({ orgId, ownerMust });
    const depositId = await ownerMust("mutation", "deposits:create", {
      orgId, quoteId, amount: 200, method: "CASH",
      idempotencyKey: `rehearsal-m486c4-deposit-${stamp}`,
    });
    const held = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(held?.status, "HELD", "M486C4 receipt remains held");
    expectEqual(held?.amountMinor, 200_000, "M486C4 literal held amount");
    const heldBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    expectHeldDepositAccountDeltas(openingBalance, heldBalance, keyOf,
      "M486C4 held receipt changes cash and liability only");
    const heldOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    expectSameOperationalProfit(openingOperational, heldOperational,
      "M486C4 held receipt has no income");

    const releaseArgs = {
      orgId, depositId, resolution: "FORFEITED",
      idempotencyKey: `rehearsal-m486c4-forfeit-${stamp}`,
    };
    const creatorAttempt = await ownerCall("mutation", "deposits:release", releaseArgs);
    if (creatorAttempt.ok || !/Deposit creator cannot resolve/i.test(creatorAttempt.error)) {
      fail("M486C4 deposit creator was not refused by separation of duties");
    }
    const refused = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(refused?.status, "HELD", "M486C4 creator refusal leaves deposit held");
    expectEqual(refused?.releaseCount ?? 0, 0, "M486C4 creator refusal writes no release");
    await resolverMust("mutation", "deposits:release", releaseArgs);
    if (Date.now() < fromDate || Date.now() > toDate) {
      unproven("M486C4 crossed its UTC accounting month during forfeiture");
    }
    const forfeited = await readDeposit({ orgId, vehicleId, depositId, ownerMust });
    expectEqual(forfeited?.status, "FORFEITED", "M486C4 deposit is forfeited");
    expectEqual(forfeited?.forfeitedAmountMinor, 200_000, "M486C4 forfeited minor amount");
    expectEqual(forfeited?.refundedAmountMinor ?? 0, 0, "M486C4 no refund amount");
    const received = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_RECEIVED",
    });
    expectExactLines(received.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 200_000 },
      { key: "CUSTOMER_DEPOSITS_LIABILITY", creditMinor: 200_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C4 receipt", customerId });
    const forfeiture = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_FORFEITED",
    });
    expectExactLines(forfeiture.lines, keyOf, [
      { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: 200_000 },
      { key: "DEPOSIT_FORFEITURE_INCOME", creditMinor: 200_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C4 forfeiture", customerId });
    const depositEvents = await ownerMust("query", "accountingLedger:listAccountingEvents", {
      orgId, sourceType: "deposits", sourceId: String(depositId), limit: 200,
    });
    if (!Array.isArray(depositEvents) || depositEvents.length >= 200) {
      unproven("M486C4 deposit event listing is absent or truncated");
    }
    expectEqual(JSON.stringify(depositEvents.map((event) => event.eventType)
      .sort((a, b) => a.localeCompare(b))),
      JSON.stringify(["DEPOSIT_RECEIVED", "DEPOSIT_FORFEITED"].sort((a, b) => a.localeCompare(b))),
      "M486C4 exactly the receipt and forfeiture events");
    const finalEntries = await allJournalEntries({ orgId, ownerMust });
    expectOnlyJournalEntriesAdded(openingEntries, finalEntries,
      [received.entry._id, forfeiture.entry._id], "M486C4 unexpected journal entry");
    const finalBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const finalIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const finalOperational = await ownerMust("query", "reports:getProfitAndLoss", operationalArgs);
    const finalCollections = await listCollectionPayments({ orgId, ownerMust });
    const priorCollections = new Map(openingCollections.map((row) => [String(row._id), row]));
    const finalCollectionIds = new Set(finalCollections.map((row) => String(row._id)));
    for (const id of priorCollections.keys()) {
      if (!finalCollectionIds.has(id)) fail("M486C4 existing collection payment disappeared");
    }
    for (const row of finalCollections) {
      const prior = priorCollections.get(String(row._id));
      if (prior && JSON.stringify(prior) !== JSON.stringify(row)) {
        fail("M486C4 an existing collection payment changed");
      }
    }
    const addedCollections = finalCollections.filter((row) => !priorCollections.has(String(row._id)));
    expectEqual(addedCollections.length, 1, "M486C4 exactly one new collection receipt");
    const incoming = addedCollections[0];
    expectEqual(incoming?.direction, "IN", "M486C4 no outbound collection payment");
    expectEqual(incoming?.method, "CASH", "M486C4 collection receipt method");
    expectEqual(incoming?.status, "POSTED", "M486C4 collection receipt status");
    expectEqual(incoming?.amount, 200, "M486C4 collection receipt amount");
    expectEqual(String(incoming?.customerId), String(customerId), "M486C4 collection receipt customer");
    expectEqual(String(incoming?.vehicleId), String(vehicleId), "M486C4 collection receipt vehicle");
    expectEqual(incoming?.reference, `Deposit ${depositId}`, "M486C4 collection receipt reference");
    expectEqual(finalIncome?.totalOtherIncome - openingIncome?.totalOtherIncome, 200_000,
      "M486C4 GL other-income delta");
    const jodMinor = (value, what) => {
      if (typeof value !== "number" || !Number.isFinite(value)) unproven(`${what} is unavailable`);
      return Math.round(value * 1_000);
    };
    expectEqual(jodMinor(finalOperational?.depositForfeitureIncome, "M486C4 final forfeiture income") -
      jodMinor(openingOperational?.depositForfeitureIncome, "M486C4 opening forfeiture income"), 200_000,
      "M486C4 operational forfeiture-income delta");
    const beforeJod = openingOperational?.depositForfeitureIncomeByCurrency?.find((row) => row.currency === "JOD")?.amount ?? 0;
    const afterJod = finalOperational?.depositForfeitureIncomeByCurrency?.find((row) => row.currency === "JOD")?.amount ?? 0;
    expectEqual(jodMinor(afterJod, "M486C4 final JOD income") -
      jodMinor(beforeJod, "M486C4 opening JOD income"), 200_000,
      "M486C4 currency-specific forfeiture-income delta");
    expectEqual(jodMinor(finalOperational?.netProfit, "M486C4 final net profit") -
      jodMinor(openingOperational?.netProfit, "M486C4 opening net profit"), 200_000,
      "M486C4 operational net-profit delta");
    expectEqual(finalOperational?.totalRevenue, openingOperational?.totalRevenue,
      "M486C4 forfeiture is not turnover");
    const delta = new Map();
    for (const [accountId, key] of keyOf) {
      if (key === "CASH_ON_HAND") delta.set(JSON.stringify([accountId, "JOD"]), 200_000);
      if (key === "DEPOSIT_FORFEITURE_INCOME") delta.set(JSON.stringify([accountId, "JOD"]), 200_000);
    }
    if (delta.size !== 2) unproven("M486C4 required chart accounts are unavailable");
    expectSameAccountBalances(openingBalance, finalBalance,
      "M486C4 liability discharged into other income", delta);
    return { depositId: String(depositId), forfeitedMinor: 200_000,
      commandsExercised: ["quotes.saveQuote", "deposits.create", "deposits.release"],
      reportsRead: ["accountingReports.trialBalance", "accountingReports.incomeStatement",
        "reports.getProfitAndLoss", "accountingLedger.listJournalEntries",
        "accountingLedger.listAccountingEvents", "collections.listPayments"] };
  });

  // The matching harness row exists in scrum486Certification.test.ts. This
  // cloud row exercises the owned, configured-financier no-deposit recognition
  // through public commands and checks the same independent JOD figures.
  await recordCase(results, "M486C5", "SCRUM-486: owned configured-financier no-deposit sale recognizes full company AR and literal 12,500/10,000 JOD income", async () => {
    const { toDate, reportArgs } = await ownedCashJodWindow({ caseId: "M486C5", orgId, ownerMust });
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const { keyOf, accountOf } = await chartIndex({ orgId, ownerMust });
    for (const [key, code] of [
      ["CASH_ON_HAND", "1100"], ["VEHICLE_INVENTORY", "1400"],
      ["ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES", "1210"],
      ["SALES_REVENUE", "4100"], ["COST_OF_VEHICLES_SOLD", "5100"],
    ]) {
      expectEqual(chart.find((a) => a.systemKey === key)?.code, code, `M486C5 chart code ${key}`);
      if (!accountOf.get(key)) unproven(`M486C5 chart account ${key} is unavailable`);
    }
    const openingBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const openingEntries = await allJournalEntries({ orgId, ownerMust });
    const customerId = await ownerMust("mutation", "customers:create", {
      orgId, firstName: "Certification", lastName: `financed-${stamp}`,
    });
    const vin = `RHS486${uuid().replace(/-/g, "").slice(0, 11)}`.toUpperCase();
    const vehicleId = await createVehicleForRehearsal(ownerMust, {
      orgId, vin, make: "Toyota", model: "Camry-486", year: 2022,
      mileage: 800, color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
      sellingPrice: 12_500, sourceType: "STOCK", status: "AVAILABLE",
      purchasePrice: 10_000, purchasePaymentMethod: "CASH",
      idempotencyKey: `rehearsal-m486c5-vehicle-${stamp}`,
    });
    const customerStatusId = await customerEligibilityStatusFor({ orgId, ownerMust });
    const companyId = await ownerMust("mutation", "finance:createCompany", {
      orgId, name: `Certification Finance ${stamp}`, profitRate: 5,
      maxTermMonths: 60, gracePeriodMonths: 0, defaultLtvPercent: 100,
      adminFees: 0, acceptedStatuses: [customerStatusId], isActive: true,
    });
    const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
      orgId, customerId, vehicleId, vehiclePrice: 12_500,
      downPayment: 0, termMonths: 48, mode: "CONFIGURED_FINANCE_COMPANY",
      companyId, customerEligibilityStatusIds: [customerStatusId],
      totalFinancedAmount: 12_500,
    });
    const applicationId = await ownerMust("mutation", "applications:createFromQuote", { orgId, quoteId });
    await ownerMust("mutation", "applications:updateStatus", { orgId, applicationId, status: "UNDER_REVIEW" });
    await resolverMust("mutation", "applications:updateStatus", { orgId, applicationId, status: "APPROVED" });
    await ownerMust("mutation", "financingEconomics:recordSubmittedQuotation", {
      orgId, applicationId, submittedQuotationMinor: 12_500_000, source: "MANUAL_ENTRY",
    });
    await resolverMust("mutation", "financingEconomics:approveDealerPurchaseAmount", {
      orgId, applicationId, approvedAmountMinor: 12_500_000, approvedFinancingAmountMinor: 12_500_000, basis: "MANUAL",
      notes: "Certification approval of the full vehicle price.",
    });
    const economicsStamp = await ownerMust("query", "applications:handoverStamp", { orgId, applicationId });
    await ownerMust("mutation", "applications:registerVehicleHandover", { orgId, applicationId, economicsStamp });
    await ownerMust("mutation", "applications:registerExpectedPayment", {
      orgId, applicationId, method: "BANK_TRANSFER", expectedDate: Date.now(),
    });
    await ownerMust("mutation", "financeDealCosts:recordLegalInvoice", {
      orgId, applicationId, legalInvoiceAmountMinor: 12_500_000,
      legalInvoiceNumber: `CERT-M486C5-${stamp}`, legalInvoiceDate: Date.now(),
      issuedTo: "FINANCE_COMPANY",
    });
    const zeroFeeId = await ownerMust("mutation", "financeDealCosts:recordDealFee", {
      expectedCurrency: "JOD", idempotencyKey: `rehearsal-m486c5-zero-fee-${stamp}`,
      orgId, applicationId, feeType: "OTHER_CLOSING_EXPENSE",
      paidBy: "DEALER", paidTo: "OTHER", accountingTreatment: "SELLING_EXPENSE",
      deductedFromSettlement: false, actualAmountMinor: 0,
      description: "No closing costs.",
    });
    await reconcileFee({
      orgId, applicationId, feeId: zeroFeeId, notes: "No fee to settle.", expectedActualAmountMinor: 0,
    });
    const beforeBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const beforeIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const saleId = await ownerMust("mutation", "applications:finalizeDeal", {
      idempotencyKey: `rehearsal-m486c5-finalize-${stamp}`, orgId, applicationId,
    });
    if (Date.now() > toDate) unproven("M486C5 crossed its UTC accounting month during finalization");
    const closed = await ownerMust("query", "applications:get", { orgId, applicationId });
    expectEqual(closed?.status, "CLOSED", "M486C5 application closed");
    expectEqual(String(closed?.finalizedSaleId), String(saleId), "M486C5 finalized sale identity");
    expectEqual(closed?.financedSaleNetReceivableMinor, 12_500_000, "M486C5 full financier debt");
    const listed = await ownerMust("query", "subledger:listReceivables", { orgId, limit: 200 });
    if (!Array.isArray(listed) || listed.length >= 200) unproven("M486C5 tenant receivable listing is absent or truncated");
    const companyClaims = listed.filter((r) =>
      r.sourceType === "finance_application" && String(r.sourceId) === String(applicationId));
    expectEqual(companyClaims.length, 1, "M486C5 exactly one finance company invoice");
    const customerClaims = listed.filter((r) =>
      r.sourceType === "sales" && String(r.sourceId) === String(saleId));
    expectEqual(customerClaims.length, 1, "M486C5 exactly one canonical customer document");
    const customerDocument = customerClaims[0];
    const customerRelatedClaims = listed.filter((r) => String(r.customerId) === String(customerId));
    expectEqual(customerRelatedClaims.length, 2, "M486C5 no extra customer receivable document");
    for (const doc of customerRelatedClaims) {
      if (String(doc._id) !== String(customerDocument._id) &&
          String(doc._id) !== String(companyClaims[0]._id)) {
        throw new Error("M486C5 unexpected customer receivable document");
      }
    }
    expectEqual(customerDocument?.payerType, "CUSTOMER", "M486C5 customer document payerType");
    expectEqual(String(customerDocument?.customerId), String(customerId), "M486C5 customer document customerId");
    expectEqual(customerDocument?.originalAmountMinor, 0, "M486C5 customer document zero claim");
    expectEqual(customerDocument?.status, "PAID", "M486C5 zero customer document is noncollectible");
    const finalizedSale = await ownerMust("query", "sales:get", { orgId, saleId });
    expectEqual(String(finalizedSale?.canonicalReceivableDocumentId), String(customerDocument._id),
      "M486C5 sale canonical customer document pointer");
    const customerBalance = await ownerMust("query", "subledger:getReceivableBalance", {
      orgId, receivableDocumentId: customerDocument._id,
    });
    expectEqual(customerBalance?.outstandingMinor, 0, "M486C5 zero customer document outstanding");
    const invoice = companyClaims[0];
    expectEqual(invoice?.sourceType, "finance_application", "M486C5 invoice sourceType");
    expectEqual(String(invoice?.sourceId), String(applicationId), "M486C5 invoice sourceId");
    for (const [field, expected] of [
      ["orgId", String(orgId)], ["customerId", String(customerId)],
      ["financeCompanyId", String(companyId)], ["payerType", "FINANCE_COMPANY"],
      ["documentType", "INVOICE"], ["status", "OPEN"],
      ["currency", "JOD"], ["scale", 3], ["originalAmountMinor", 12_500_000],
    ]) {
      const actual = field.endsWith("Id") ? String(invoice?.[field]) : invoice?.[field];
      expectEqual(actual, expected, `M486C5 invoice ${field}`);
    }
    const invoiceBalance = await ownerMust("query", "subledger:getReceivableBalance", {
      orgId, receivableDocumentId: invoice._id,
    });
    expectEqual(String(invoiceBalance?.doc?._id), String(invoice._id), "M486C5 collectible invoice identity");
    expectEqual(invoiceBalance?.outstandingMinor, 12_500_000, "M486C5 company invoice outstanding");
    const acquisition = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicles", sourceId: vehicleId, eventType: "VEHICLE_ACQUIRED",
    });
    expectExactLines(acquisition.lines, keyOf, [
      { key: "VEHICLE_INVENTORY", debitMinor: 10_000_000 },
      { key: "CASH_ON_HAND", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C5 owned acquisition" });
    for (const line of acquisition.lines) {
      expectEqual(String(line.vehicleId), String(vehicleId), "M486C5 acquisition vehicle dimension");
    }
    const sale = await eventAndJournal({
      orgId, ownerMust, sourceType: "sales", sourceId: saleId, eventType: "SALE_COMPLETED",
    });
    expectExactLines(sale.lines, keyOf, [
      { key: "ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES", debitMinor: 12_500_000 },
      { key: "SALES_REVENUE", creditMinor: 12_500_000 },
      { key: "COST_OF_VEHICLES_SOLD", debitMinor: 10_000_000 },
      { key: "VEHICLE_INVENTORY", creditMinor: 10_000_000 },
    ], { currency: "JOD", decimals: 3, what: "M486C5 financed sale" });
    for (const key of ["ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES", "SALES_REVENUE"]) {
      const line = sale.lines.find((l) => keyOf.get(String(l.accountId)) === key);
      expectEqual(String(line?.customerId), String(customerId), `M486C5 ${key} customer dimension`);
    }
    const companyArLine = sale.lines.find((l) =>
      keyOf.get(String(l.accountId)) === "ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES");
    expectEqual(String(companyArLine?.financeCompanyId), String(companyId),
      "M486C5 finance company dimension");
    for (const line of sale.lines) {
      expectEqual(String(line.vehicleId), String(vehicleId), "M486C5 financed sale vehicle dimension");
    }
    const finalEntries = await allJournalEntries({ orgId, ownerMust });
    expectOnlyJournalEntriesAdded(openingEntries, finalEntries,
      [acquisition.entry._id, sale.entry._id], "M486C5 unexpected journal entry");
    const afterBalance = await ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const deltas = new Map([
      ["CASH_ON_HAND", -10_000_000],
      ["ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES", 12_500_000],
      ["SALES_REVENUE", 12_500_000],
      ["COST_OF_VEHICLES_SOLD", 10_000_000],
    ].map(([key, amount]) => [JSON.stringify([String(accountOf.get(key)), "JOD"]), amount]));
    expectSameAccountBalances(openingBalance, afterBalance, "M486C5 full public trial balance", deltas);
    const inventoryKey = JSON.stringify([String(accountOf.get("VEHICLE_INVENTORY")), "JOD"]);
    const openingInventory = (openingBalance?.rows ?? []).find((r) =>
      JSON.stringify([String(r.accountId), r.currency]) === inventoryKey)?.netMinor ?? 0;
    const beforeInventory = (beforeBalance?.rows ?? []).find((r) =>
      JSON.stringify([String(r.accountId), r.currency]) === inventoryKey)?.netMinor ?? 0;
    expectEqual(beforeInventory - openingInventory, 10_000_000, "M486C5 acquisition capitalizes inventory");
    const afterIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const rowTotal = (report, bucket, code) => (report?.[bucket] ?? [])
      .filter((row) => row.currency === "JOD" && row.code === code)
      .reduce((sum, row) => sum + row.netMinor, 0);
    expectEqual(rowTotal(afterIncome, "revenueRows", "4100") - rowTotal(beforeIncome, "revenueRows", "4100"),
      12_500_000, "M486C5 public income revenue row 4100");
    expectEqual(rowTotal(afterIncome, "cogsRows", "5100") - rowTotal(beforeIncome, "cogsRows", "5100"),
      10_000_000, "M486C5 public income COGS row 5100");
    for (const [field, delta] of [
      ["totalRevenue", 12_500_000], ["totalCogs", 10_000_000],
      ["grossProfit", 2_500_000], ["netIncome", 2_500_000],
    ]) {
      expectEqual(afterIncome?.[field] - beforeIncome?.[field], delta, `M486C5 public income ${field}`);
    }
    return { applicationId: String(applicationId), saleId: String(saleId),
      companyId: String(companyId), invoiceId: String(invoice._id),
      currency: "JOD", companyReceivableMinor: 12_500_000,
      revenueMinor: 12_500_000, cogsMinor: 10_000_000,
      commandsExercised: ["vehicles.create", "finance.createCompany", "quotes.saveQuote",
        "applications.createFromQuote", "applications.updateStatus",
        "financingEconomics.recordSubmittedQuotation", "financingEconomics.approveDealerPurchaseAmount",
        "applications.registerVehicleHandover", "applications.registerExpectedPayment",
        "financeDealCosts.recordLegalInvoice", "financeDealCosts.recordDealFee",
        "financeDealCosts.reconcileDealFee", "applications.finalizeDeal"],
      reportsRead: ["subledger.listReceivables", "subledger.getReceivableBalance",
        "accountingLedger.listAccountingEvents", "accountingLedger.getJournalEntry",
        "accountingReports.trialBalance", "accountingReports.incomeStatement"] };
  });

  // ── FD1 — the financed deal's cash receipt settles the exact recorded debt ──
  //
  // SCRUM-241's supported-path confirmation on a real deployment (owner-proxy
  // c19230: "include the supported-path result in the real-preview floor").
  // A through-dealership financed deal is walked with the product's own
  // mutations by its two seats — the OWNER submits and the MANAGER approves,
  // the same segregation SETUP explains — to finalization, and the company's
  // payment is then received. What is asserted is that ONE server-proven
  // figure, in the receivable's own denomination, is what the application
  // records, what the canonical payment carries, what the allocation settles
  // and what the GL posts: the frozen recognition figure, the canonical
  // receivable and the receipt all agree, and a receipt that disagrees is
  // refused with nothing written. The cross-currency refusals themselves are
  // proven in `convex/scrum241FinanceReceiptAuthority.test.ts`; changing this
  // shared organization's currency is not something a rehearsal may do.
  // With a full transfer, this fixture's quote principal and approved amount
  // coincide. The distinct frozen-figure-vs-principal refusal is covered by
  // `convex/scrum241FinanceReceiptAuthority.test.ts`, not by this cloud case.
  await recordCase(
    results,
    "FD1",
    "a financed deal's cash receipt settles the exact recorded finance-company receivable in its own currency",
    async () => {
      const stamp = Date.now().toString(36);
      const denom = await orgDenomination({ orgId, ownerMust });
      const m = denom.minorPerMajor;
      const { keyOf } = await chartIndex({ orgId, ownerMust });

      const vehicleId = await makeVehicle({ orgId, ownerMust, label: `fd1${stamp}` });
      const customerId = await ownerMust("mutation", "customers:create", {
        orgId,
        firstName: "Rehearsal",
        lastName: `fd1-${stamp}`,
      });
      const customerStatusId = await customerEligibilityStatusFor({ orgId, ownerMust });
      const companyId = await ownerMust("mutation", "finance:createCompany", {
        orgId,
        name: `Rehearsal Finance ${stamp}`,
        profitRate: 5,
        maxTermMonths: 60,
        gracePeriodMonths: 0,
        // The product refuses to quote for a company with no LTV; the first
        // cloud run of this case failed on exactly that.
        defaultLtvPercent: 100,
        // Explicit zero is a configured execution-fee policy; undefined means
        // unknown and must be rejected by the product.
        adminFees: 0,
        acceptedStatuses: [customerStatusId],
        isActive: true,
      });
      const price = 22000;
      const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
        orgId,
        customerId,
        vehicleId,
        vehiclePrice: price,
        downPayment: 0,
        termMonths: 48,
        mode: "CONFIGURED_FINANCE_COMPANY",
        companyId,
        customerEligibilityStatusIds: [customerStatusId],
        totalFinancedAmount: price,
      });
      const applicationId = await ownerMust("mutation", "applications:createFromQuote", { orgId, quoteId });
      await ownerMust("mutation", "applications:updateStatus", { orgId, applicationId, status: "UNDER_REVIEW" });
      await resolverMust("mutation", "applications:updateStatus", { orgId, applicationId, status: "APPROVED" });
      // Pins the deal's economics — and its denomination — to what the org uses now.
      await ownerMust("mutation", "financingEconomics:recordSubmittedQuotation", {
        orgId,
        applicationId,
        submittedQuotationMinor: price * m,
        source: "MANUAL_ENTRY",
      });
      await resolverMust("mutation", "financingEconomics:approveDealerPurchaseAmount", {
        orgId,
        applicationId,
        approvedAmountMinor: price * m, approvedFinancingAmountMinor: price * m,
        basis: "MANUAL",
        notes: "Approved at the quotation.",
      });
      const economicsStamp = await ownerMust("query", "applications:handoverStamp", { orgId, applicationId });
      await ownerMust("mutation", "applications:registerVehicleHandover", { orgId, applicationId, economicsStamp });
      await ownerMust("mutation", "applications:registerExpectedPayment", {
        orgId,
        applicationId,
        method: "BANK_TRANSFER",
        expectedDate: Date.now(),
      });
      await ownerMust("mutation", "financeDealCosts:recordLegalInvoice", {
        orgId,
        applicationId,
        legalInvoiceAmountMinor: price * m,
        legalInvoiceNumber: `INV-FD1-${stamp}`,
        legalInvoiceDate: Date.now(),
        issuedTo: "FINANCE_COMPANY",
      });
      const dealerCost = 375 * m;
      const deductedFeeId = await ownerMust("mutation", "financeDealCosts:recordDealFee", {
        idempotencyKey: `rehearsal-fd1-deducted-fee-${stamp}`,
        orgId,
        applicationId,
        feeType: "LICENSING",
        paidBy: "DEALER",
        paidTo: "FINANCE_COMPANY",
        accountingTreatment: "FINANCE_COMPANY_COMMISSION",
        deductedFromSettlement: true,
        actualAmountMinor: dealerCost,
        description: "Intentionally invalid deduction from the full transfer.",
        expectedCurrency: denom.currency,
      });
      await reconcileFee({
        orgId,
        applicationId,
        feeId: deductedFeeId,
        notes: "Reviewed before testing the forbidden settlement deduction.",
        expectedActualAmountMinor: dealerCost,
      });
      const deductedClose = await ownerCall("mutation", "applications:finalizeDeal", {
        idempotencyKey: `rehearsal-fd1-deducted-close-${stamp}`,
        orgId,
        applicationId,
      });
      if (deductedClose.ok || !/transfers the full approved amount/i.test(String(deductedClose.error ?? ""))) {
        fail("a cost deducted from the finance company's full transfer was not refused for that reason");
      }
      const afterDeductedRefusal = await ownerMust("query", "applications:get", { orgId, applicationId });
      if (afterDeductedRefusal?.status === "CLOSED") fail("the refused deducted-cost close still closed the application");
      const receivablesAfterDeductedRefusal = await ownerMust("query", "subledger:listReceivables", { orgId, customerId, limit: 50 });
      expectEqual(
        (receivablesAfterDeductedRefusal ?? []).filter((r) =>
          r.sourceType === "finance_application" && String(r.sourceId) === String(applicationId)
        ).length,
        0,
        "finance-company receivables after the refused deducted-cost close"
      );
      await ownerMust("mutation", "financeDealCosts:voidDealFee", {
        orgId,
        feeId: deductedFeeId,
        reason: "The finance company transfers the full approved amount; record this as a separate dealer payment.",
      });
      // SCRUM-435 (full transfer): the company remits the FULL approved amount, so a
      // cost can no longer be deducted from its transfer. This is a normal deal
      // cost the dealer bears; it must not change what the company owes.
      const feeId = await ownerMust("mutation", "financeDealCosts:recordDealFee", {
        idempotencyKey: `rehearsal-fd1-fee-${stamp}`,
        orgId,
        applicationId,
        feeType: "LICENSING",
        paidBy: "DEALER",
        paidTo: "GOVERNMENT",
        accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
        deductedFromSettlement: false,
        actualAmountMinor: dealerCost,
        description: "A normal deal cost borne by the dealer.",
        // SCRUM-319: every cost write names the currency its integer is in.
        expectedCurrency: denom.currency,
      });
      await reconcileFee({ orgId, applicationId, feeId, notes: "Matched.", expectedActualAmountMinor: dealerCost });
      // A BANK_TRANSFER names the physical bank it left or reached: a zero-balance,
      // same-org, active bank in the deal's denomination, created through the
      // authorized public command; no existing bank is ever selected. It is made
      // here, before the dealer's handover payment, because that payment (SCRUM-54)
      // and the later finance-company receipt both name a bank.
      const receiptBankAccountId = await ownerMust("mutation", "bankAccounts:create", {
        orgId,
        name: `Rehearsal receiving bank ${stamp}`,
        currency: denom.currency,
        openingBalanceMinor: 0,
        openingBalanceDate: Date.now(),
      });
      if (!receiptBankAccountId) fail("bankAccounts:create returned no id for the receiving bank");
      // The full finance-company transfer does not pay this dealer-borne
      // handover cost. Record its separate bank payment before closing.
      await ownerMust("mutation", "financeDealCosts:recordDirectFeePayment", {
        orgId,
        feeId,
        method: "BANK_TRANSFER",
        bankAccountId: receiptBankAccountId,
        paidAt: fd1DirectPaymentTime(bookkeeping.openedAt),
        expectedAmountMinor: dealerCost,
        idempotencyKey: `rehearsal-fd1-direct-payment-${stamp}`,
      });
      const costPayment = await eventAndJournal({
        orgId,
        ownerMust,
        sourceType: "financeDealFees",
        sourceId: String(feeId),
        eventType: "HANDOVER_COST_PAID_DIRECT",
      });
      expectExactLines(
        costPayment.lines,
        keyOf,
        [
          { key: "OWNERSHIP_TRANSFER_EXPENSE", debitMinor: dealerCost },
          { key: "BANK_ACCOUNT", creditMinor: dealerCost },
        ],
        { currency: denom.currency, decimals: denom.decimals, what: "the dealer-paid handover cost posting" }
      );
      const costBankLines = costPayment.lines.filter((l) => keyOf.get(String(l.accountId)) === "BANK_ACCOUNT");
      expectEqual(costBankLines.length, 1, "BANK_ACCOUNT lines on the dealer-paid handover cost posting");
      expectEqual(String(costBankLines[0].bankAccountId), String(receiptBankAccountId), "the bank identity on the handover cost's BANK_ACCOUNT journal line");
      // SCRUM-407: no manual classification step — finalizeDeal checks the
      // deal's closing readiness itself.
      const saleId = await ownerMust("mutation", "applications:finalizeDeal", {
        idempotencyKey: `rehearsal-fd1-finalize-${stamp}`,
        orgId,
        applicationId,
      });

      const closed = await ownerMust("query", "applications:get", { orgId, applicationId });
      expectEqual(closed?.status, "CLOSED", "application status after finalizeDeal");
      // Full transfer: what the company owes is the whole approved amount, not net of any dealer cost.
      const net = price * m;
      expectEqual(closed?.financedSaleNetReceivableMinor, net, "the frozen figure the company owes (the full approved amount)");

      // The canonical receivable the finalization opened, in the pinned denomination.
      const receivables = await ownerMust("query", "subledger:listReceivables", { orgId, customerId, limit: 50 });
      const financeReceivables = (receivables ?? []).filter(
        (r) => r.sourceType === "finance_application" && String(r.sourceId) === String(applicationId)
      );
      expectEqual(financeReceivables.length, 1, "finance-company receivables for the application");
      const receivable = financeReceivables[0];
      expectEqual(receivable.payerType, "FINANCE_COMPANY", "the receivable's payer type");
      expectEqual(String(receivable.financeCompanyId), String(companyId), "the receivable's finance company");
      expectEqual(receivable.originalAmountMinor, net, "the receivable's original amount");
      expectEqual(receivable.currency, denom.currency, "the receivable's currency");
      expectEqual(receivable.scale, denom.decimals, "the receivable's minor-unit scale");
      expectEqual(receivable.status, "OPEN", "the receivable's status before the receipt");

      // A refused receipt leaves no application settlement, allocation or receipt event.
      const expectNothingWritten = async (what) => {
        const after = await ownerMust("query", "applications:get", { orgId, applicationId });
        if (after?.disbursedAt !== undefined) fail(`${what} still marked the application disbursed`);
        const allocations = await ownerMust("query", "subledger:listAllocations", { orgId, receivableDocumentId: receivable._id });
        expectEqual((allocations ?? []).length, 0, `allocations after ${what}`);
        const events = await ownerMust("query", "accountingLedger:listAccountingEvents", {
          orgId,
          sourceType: "financeApplications",
          sourceId: `disbursement_${applicationId}`,
          limit: 50,
        });
        expectEqual((events ?? []).length, 0, `FINANCE_CASH_RECEIVED events after ${what}`);
      };

      // SCRUM-54 bank receipt contract. Two independent observations must agree:
      // what the candidate's own source declares for this command (read as data
      // from the exact tested SHA), and what the deployed backend does with the
      // field. A probe with a non-id value writes nothing on either backend: a
      // pre-SCRUM-54 validator refuses the unknown field, a SCRUM-54 validator
      // refuses the malformed id. Disagreement, or agreement on the legacy contract,
      // is a FAIL, never a quiet fallback to the legacy flow - that would let a
      // broken or missing bank feature pass.
      const declaredBank = ctx.candidateFinanceReceiptNamesBank;
      if (typeof declaredBank !== "boolean") {
        unproven("the candidate's confirmDisbursement contract could not be read from the tested source, so the FD1 bank contract has no expectation to be held to");
      }
      const probe = await ownerCall("mutation", "applications:confirmDisbursement", {
        orgId,
        applicationId,
        disbursedAmountMinor: net - dealerCost,
        idempotencyKey: `rehearsal-fd1-contract-probe-${stamp}`,
        bankAccountId: "rehearsal-contract-probe-not-an-id",
      });
      if (probe.ok) fail("the bank-contract probe (a malformed bank id on a short receipt) was accepted");
      const probeError = String(probe.error ?? "");
      const observedLegacy = /extra field/i.test(probeError) && /bankAccountId/i.test(probeError);
      const observedBank = /bankAccountId/i.test(probeError) && !/extra field/i.test(probeError);
      if (observedBank === observedLegacy) {
        fail(`the bank-contract probe was refused in a way that identifies neither contract: ${probeError.slice(0, 200)}`);
      }
      if (declaredBank !== observedBank) {
        fail(
          declaredBank
            ? "the tested source declares a bank on confirmDisbursement but the deployed backend does not take one (the bank feature is absent or not deployed)"
            : "the deployed backend takes a bank on confirmDisbursement but the tested source does not declare one"
        );
      }
      // Source and backend agreeing on the legacy contract is the defect itself - the
      // bank feature is absent - not a pass.
      if (!observedBank) {
        fail("the tested source and deployed backend both lack the SCRUM-54 bank contract on confirmDisbursement (the bank feature is absent)");
      }
      await expectNothingWritten("the contract probe");

      // The correct amount with NO bank, while a valid bank exists, is refused for
      // the missing bank - never defaulted to the one bank there is - and writes nothing.
      const noBank = await ownerCall("mutation", "applications:confirmDisbursement", {
        orgId,
        applicationId,
        disbursedAmountMinor: net,
        idempotencyKey: `rehearsal-fd1-nobank-${stamp}`,
      });
      if (noBank.ok) fail("a BANK_TRANSFER receipt that named no bank was accepted (a bank must never be defaulted)");
      if (!/Select the bank account the finance company's payment was received into/i.test(String(noBank.error ?? ""))) {
        fail(`the bank-less receipt was refused for the wrong reason: ${String(noBank.error ?? "").slice(0, 200)}`);
      }
      await expectNothingWritten("the bank-less receipt");

      // A remittance short by the dealer's own cost is not what the company owes:
      // refused, with no application settlement, allocation or receipt event. It
      // names the valid bank too, so the ONLY thing wrong with it is the amount -
      // a backend that wrongly accepted it would not hide behind a missing bank.
      const wrongAmount = await ownerCall("mutation", "applications:confirmDisbursement", {
        orgId,
        applicationId,
        disbursedAmountMinor: net - dealerCost,
        idempotencyKey: `rehearsal-fd1-short-${stamp}`,
        bankAccountId: receiptBankAccountId,
      });
      if (wrongAmount.ok) fail("a SHORT receipt (net of the dealer's own cost) was accepted on a deal where the company transfers the full approved amount");
      if (!/not what this financing company owes/i.test(String(wrongAmount.error ?? ""))) {
        fail(`the short receipt was refused for the wrong reason: ${String(wrongAmount.error ?? "").slice(0, 200)}`);
      }
      await expectNothingWritten("the refused receipt");

      // The actual remittance: accepted once, and it replays to the same outcome.
      const confirmArgs = {
        orgId,
        applicationId,
        disbursedAmountMinor: net,
        idempotencyKey: `rehearsal-fd1-receipt-${stamp}`,
        bankAccountId: receiptBankAccountId,
      };
      await ownerMust("mutation", "applications:confirmDisbursement", confirmArgs);
      await ownerMust("mutation", "applications:confirmDisbursement", confirmArgs);

      const settled = await ownerMust("query", "applications:get", { orgId, applicationId });
      expectEqual(settled?.disbursedAmountMinor, net, "the amount the application records as received");
      expectEqual(settled?.settlementStatus, "FULLY_SETTLED", "the application's settlement status");

      const balance = await ownerMust("query", "subledger:getReceivableBalance", { orgId, receivableDocumentId: receivable._id });
      expectEqual(balance?.doc?.status, "PAID", "the receivable's status after the receipt");
      expectEqual(balance?.outstandingMinor, 0, "the receivable's outstanding after the receipt");

      const allocations = await ownerMust("query", "subledger:listAllocations", { orgId, receivableDocumentId: receivable._id });
      const active = (allocations ?? []).filter((a) => a.status === "ACTIVE");
      expectEqual(active.length, 1, "ACTIVE allocations on the receivable (one receipt, replayed once)");
      expectEqual(active[0].amountMinor, net, "the allocation's amount");
      expectEqual(active[0].currency, denom.currency, "the allocation's currency");
      const payment = await ownerMust("query", "subledger:getPaymentBalance", { orgId, paymentId: active[0].paymentId });
      expectEqual(payment?.payment?.payerType, "FINANCE_COMPANY", "the canonical payment's payer type");
      expectEqual(payment?.payment?.amountMinor, net, "the canonical payment's amount");
      expectEqual(payment?.payment?.currency, denom.currency, "the canonical payment's currency");
      expectEqual(payment?.payment?.scale, denom.decimals, "the canonical payment's scale");
      expectEqual(payment?.unappliedMinor, 0, "the canonical payment's unapplied remainder");

      // One FINANCE_CASH_RECEIVED occurrence, bound to its journal, posting
      // exactly Dr Bank / Cr AR-Finance Companies for the net, in the
      // receivable's denomination.
      const cash = await eventAndJournal({
        orgId,
        ownerMust,
        sourceType: "financeApplications",
        sourceId: `disbursement_${applicationId}`,
        eventType: "FINANCE_CASH_RECEIVED",
      });
      expectExactLines(
        cash.lines,
        keyOf,
        [
          { key: "BANK_ACCOUNT", debitMinor: net },
          { key: "ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES", creditMinor: net },
        ],
        { currency: denom.currency, decimals: denom.decimals, what: "the finance cash receipt posting" }
      );
      // The receipt's bank identity must reach the ledger, not only the application.
      const bankLines = cash.lines.filter((l) => keyOf.get(String(l.accountId)) === "BANK_ACCOUNT");
      expectEqual(bankLines.length, 1, "BANK_ACCOUNT lines on the finance cash receipt");
      expectEqual(String(bankLines[0].bankAccountId), String(receiptBankAccountId), "the bank identity on the BANK_ACCOUNT journal line");

      return {
        applicationId: String(applicationId),
        saleId: String(saleId),
        currency: denom.currency,
        minorUnitScale: m,
        approvedAmountMinor: price * m,
        dealerCostMinor: dealerCost,
        netRemittanceMinor: net,
        receivable: { id: String(receivable._id), originalAmountMinor: receivable.originalAmountMinor, statusAfter: balance?.doc?.status },
        payment: { id: String(active[0].paymentId), amountMinor: payment?.payment?.amountMinor, currency: payment?.payment?.currency },
        allocationMinor: active[0].amountMinor,
        journal: { entryId: String(cash.entry._id), journalNumber: cash.entry.journalNumber },
        shortReceiptRefused: true,
        bankContract: "named-bank",
        receiptBankAccountId: String(receiptBankAccountId),
        commandsExercised: [
          "finance.createCompany", "quotes.saveQuote", "applications.createFromQuote", "applications.updateStatus",
          "financingEconomics.recordSubmittedQuotation", "financingEconomics.approveDealerPurchaseAmount",
          "applications.registerVehicleHandover", "applications.registerExpectedPayment",
          "financeDealCosts.recordLegalInvoice", "financeDealCosts.recordDealFee", "financeDealCosts.voidDealFee", "financeDealCosts.reconcileDealFee", "financeDealCosts.recordDirectFeePayment",
          "applications.finalizeDeal", "bankAccounts.create", "applications.confirmDisbursement",
        ],
      };
    }
  );


  // ── FD2 — a deal's costs are denominated once (SCRUM-319) ──────────────────
  //
  // The defect this guards: a cost line recorded in the org currency of its
  // day on a deal with no economics pin, then read and edited at whatever
  // scale the org uses NOW. Nothing converted, nothing refused — 150.000 JOD
  // became 1,500.00 USD on screen and the next actual landed on the JOD row as
  // 15.000. The contract: the caller names the currency it counted in, the
  // server proves the deal's own and refuses a mismatch with nothing written;
  // the org currency locks the moment a deal or a money fact exists; no total
  // is published across currencies.
  //
  // Part A runs on the shared organization, whose currency is never changed
  // by a rehearsal. Part B creates disposable second organizations to exercise
  // the ordering between a settings change and the first record that locks it.
  await recordCase(
    results,
    "FD2",
    "a deal's handover costs are recorded in the deal's own currency; a stale or foreign currency is refused with nothing written; the org currency locks",
    async () => {
      const stamp = Date.now().toString(36);
      const denom = await orgDenomination({ orgId, ownerMust });
      const m = denom.minorPerMajor;
      const sameScaleCode = Object.keys(CURRENCY_SCALES).find(
        (code) => code !== denom.currency && CURRENCY_SCALES[code] === denom.decimals
      );
      const otherScaleCode = Object.keys(CURRENCY_SCALES).find(
        (code) => code !== denom.currency && CURRENCY_SCALES[code] !== denom.decimals
      );
      if (!sameScaleCode || !otherScaleCode) unproven("no foreign currency codes to probe with");

      const vehicleId = await makeVehicle({ orgId, ownerMust, label: `fd2${stamp}` });
      const customerId = await ownerMust("mutation", "customers:create", { orgId, firstName: "Rehearsal", lastName: `fd2-${stamp}` });
      const customerStatusId = await customerEligibilityStatusFor({ orgId, ownerMust });
      const companyId = await ownerMust("mutation", "finance:createCompany", {
        orgId, name: `Rehearsal Finance FD2 ${stamp}`, profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0,
        defaultLtvPercent: 100, adminFees: 0, acceptedStatuses: [customerStatusId], isActive: true,
      });
      const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
        orgId, customerId, vehicleId, vehiclePrice: 22000, downPayment: 0, termMonths: 48,
        mode: "CONFIGURED_FINANCE_COMPANY", companyId,
        customerEligibilityStatusIds: [customerStatusId], totalFinancedAmount: 22000,
      });
      // UNPINNED on purpose: no quotation, no approval. The early licensing
      // estimate is the deal's first money fact.
      const applicationId = await ownerMust("mutation", "applications:createFromQuote", { orgId, quoteId });

      const listCosts = () => ownerMust("query", "financeDealCosts:listDealCosts", { orgId, applicationId });
      const feeKey = `rehearsal-fd2-fee-${stamp}`;
      const feeArgs = {
        idempotencyKey: feeKey,
        orgId,
        applicationId,
        feeType: "OWNERSHIP_TRANSFER",
        description: "Transfer at the licensing department",
        estimatedAmountMinor: 150 * m,
        paidBy: "DEALER",
        paidTo: "GOVERNMENT",
        accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
        source: "MANUAL",
        expectedCurrency: denom.currency,
      };
      const feeId = await ownerMust("mutation", "financeDealCosts:recordDealFee", feeArgs);
      let listed = await listCosts();
      expectEqual(listed.currency, denom.currency, "the deal's currency after the first cost");
      expectEqual(listed.fees.length, 1, "cost lines after one add");
      expectEqual(listed.fees[0].currency, denom.currency, "the stored line's currency");
      expectEqual(listed.fees[0].estimatedAmountMinor, 150 * m, "the stored estimate");
      expectEqual(listed.summaryUnavailable, null, "summary availability on a single-currency deal");
      expectEqual(listed.summary?.estimatedTotalMinor, 150 * m, "the estimated total");

      // Exact retry replays the same line; the same key with a changed intent
      // refuses; neither adds a line.
      const replay = await ownerMust("mutation", "financeDealCosts:recordDealFee", feeArgs);
      expectEqual(String(replay), String(feeId), "the replayed add's identity");
      const changedIntent = await ownerCall("mutation", "financeDealCosts:recordDealFee", { ...feeArgs, description: "Plates" });
      if (changedIntent.ok) fail("the same key with a different description was accepted as a replay");
      if (!/different request content/i.test(changedIntent.error)) {
        fail(`the changed-intent refusal is not the identity check: ${changedIntent.error.slice(0, 200)}`);
      }
      expectEqual((await listCosts()).fees.length, 1, "cost lines after the replay and the changed-intent attempt");

      // A currency the caller believes in but the deal is not kept in — same
      // decimals, different decimals, missing — is refused before any write.
      const refusals = {};
      for (const [label, patch] of [
        ["sameScale", { expectedCurrency: sameScaleCode }],
        ["otherScale", { expectedCurrency: otherScaleCode, estimatedAmountMinor: 150 * 10 ** CURRENCY_SCALES[otherScaleCode] }],
        ["lowercase", { expectedCurrency: denom.currency.toLowerCase() }],
      ]) {
        const attempt = await ownerCall("mutation", "financeDealCosts:recordDealFee", {
          ...feeArgs, ...patch, idempotencyKey: `${feeKey}-${label}`,
        });
        if (attempt.ok) fail(`a cost entered in ${patch.expectedCurrency} was accepted on a ${denom.currency} deal (${label})`);
        if (/ArgumentValidationError/i.test(attempt.error)) {
          fail(`the ${label} refusal came from the argument validator, not the denomination check: ${attempt.error.slice(0, 200)}`);
        }
        refusals[label] = attempt.error.slice(0, 160);
      }
      const missing = await ownerCall("mutation", "financeDealCosts:recordDealFee", {
        ...feeArgs, expectedCurrency: undefined, idempotencyKey: `${feeKey}-missing`,
      });
      if (missing.ok) fail("a cost with NO currency stated was accepted");
      refusals.missing = missing.error.slice(0, 160);
      expectEqual((await listCosts()).fees.length, 1, "cost lines after the refused foreign-currency adds");

      // EDIT compares with the STORED row, never with what the caller believes.
      const staleEdit = await ownerCall("mutation", "financeDealCosts:recordActualFeeAmount", {
        orgId, feeId, actualAmountMinor: 150 * 10 ** CURRENCY_SCALES[otherScaleCode], expectedCurrency: otherScaleCode,
      });
      if (staleEdit.ok) fail(`an actual entered in ${otherScaleCode} was patched onto a ${denom.currency} line`);
      if (/ArgumentValidationError/i.test(staleEdit.error)) {
        fail(`the stale-edit refusal came from the argument validator: ${staleEdit.error.slice(0, 200)}`);
      }
      listed = await listCosts();
      expectEqual(listed.fees[0].actualAmountMinor, undefined, "the actual after the refused foreign-currency edit");
      await ownerMust("mutation", "financeDealCosts:recordActualFeeAmount", {
        orgId, feeId, actualAmountMinor: 152 * m, expectedCurrency: denom.currency,
      });
      listed = await listCosts();
      expectEqual(listed.fees[0].actualAmountMinor, 152 * m, "the actual after the same-currency edit");
      expectEqual(listed.fees[0].currency, denom.currency, "the line's currency after the edit (never relabelled)");
      expectEqual(listed.summary?.actualTotalMinor, 152 * m, "the actual total");

      // The organization's currency is LOCKED: this org holds deals and cost
      // lines, and the product refuses to reinterpret them. (The rehearsal
      // never changes the shared org's currency; this is the refusal path.)
      const lock = await ownerCall("mutation", "orgSettings:upsert", { orgId, currency: otherScaleCode, currencySymbol: "?" });
      if (lock.ok) fail(`the organization's currency was changed to ${otherScaleCode} while deals and cost lines exist`);
      if (!/cannot be changed after financial records exist/i.test(lock.error)) {
        fail(`the currency change was refused for a different reason than the lock: ${lock.error.slice(0, 200)}`);
      }
      const settingsAfter = await orgDenomination({ orgId, ownerMust });
      expectEqual(settingsAfter.currency, denom.currency, "the org currency after the refused change");

      // Removal is an audited void, and it leaves the totals.
      await ownerMust("mutation", "financeDealCosts:voidDealFee", { orgId, feeId, reason: "Entered on the wrong deal." });
      listed = await listCosts();
      expectEqual(listed.fees.length, 0, "live cost lines after the void");
      expectEqual(listed.summary?.lineCount, 0, "line count after the void");

      // ── Part B: the ordering between a settings change and the first locking
      // record, on DISPOSABLE organizations the caller creates and owns.
      //
      // Honest scope: the two mutations are issued from one client without
      // awaiting between them. The platform serialises them in SOME order; the
      // assertion is that the end state is consistent with whichever order
      // occurred — never a deal denominated in one currency under settings that
      // say another — and that a cost entered with the pre-race belief is
      // accepted or refused exactly according to that outcome. Simultaneity at
      // the server is NOT proven by this probe.
      const rounds = [];
      for (let round = 0; round < 3; round += 1) {
        const org2 = await ownerMust("mutation", "organizations:create", { name: `Rehearsal FD2 ${stamp}-${round}` });
        if (String(org2) === String(orgId)) fail("the disposable organization is the shared one");
        const before = await orgDenomination({ orgId: org2, ownerMust });
        // Empty onboarding: the currency can still be chosen.
        await ownerMust("mutation", "orgSettings:upsert", { orgId: org2, currency: before.currency, currencySymbol: "?" });
        const v2 = await makeVehicle({ orgId: org2, ownerMust, label: `fd2r${round}${stamp}` });
        const c2 = await ownerMust("mutation", "customers:create", { orgId: org2, firstName: "Rehearsal", lastName: `fd2r-${round}-${stamp}` });
        const customerStatus2 = await customerEligibilityStatusFor({ orgId: org2, ownerMust });
        const co2 = await ownerMust("mutation", "finance:createCompany", {
          orgId: org2, name: `Rehearsal Finance FD2r ${round} ${stamp}`, profitRate: 5, maxTermMonths: 60,
          gracePeriodMonths: 0, defaultLtvPercent: 100, adminFees: 0,
          acceptedStatuses: [customerStatus2], isActive: true,
        });
        const q2 = await ownerMust("mutation", "quotes:saveQuote", {
          orgId: org2, customerId: c2, vehicleId: v2, vehiclePrice: 22000, downPayment: 0, termMonths: 48,
          mode: "CONFIGURED_FINANCE_COMPANY", companyId: co2,
          customerEligibilityStatusIds: [customerStatus2], totalFinancedAmount: 22000,
        });
        const [switched, created] = await Promise.all([
          ownerCall("mutation", "orgSettings:upsert", { orgId: org2, currency: otherScaleCode, currencySymbol: "?" }),
          ownerCall("mutation", "applications:createFromQuote", { orgId: org2, quoteId: q2 }),
        ]);
        if (!created.ok) fail(`round ${round}: the application could not be created: ${created.error.slice(0, 200)}`);
        const app2 = created.value;
        const after = await orgDenomination({ orgId: org2, ownerMust });
        // Consistency: the settings say what the switch's outcome says.
        expectEqual(after.currency, switched.ok ? otherScaleCode : before.currency, `round ${round}: org currency after the race`);
        if (!switched.ok && !/cannot be changed after financial records exist/i.test(switched.error)) {
          fail(`round ${round}: the switch was refused for a different reason than the lock: ${switched.error.slice(0, 200)}`);
        }
        // A cost entered with the PRE-RACE belief is accepted iff that belief
        // still holds; a cost entered in the org's actual currency is accepted.
        const stale = await ownerCall("mutation", "financeDealCosts:recordDealFee", {
          ...feeArgs, orgId: org2, applicationId: app2, idempotencyKey: `${feeKey}-r${round}-stale`,
          expectedCurrency: before.currency, estimatedAmountMinor: 150 * before.minorPerMajor,
        });
        expectEqual(stale.ok, after.currency === before.currency, `round ${round}: a cost entered in the pre-race currency`);
        const current = await ownerCall("mutation", "financeDealCosts:recordDealFee", {
          ...feeArgs, orgId: org2, applicationId: app2, idempotencyKey: `${feeKey}-r${round}-current`,
          expectedCurrency: after.currency, estimatedAmountMinor: 150 * after.minorPerMajor,
        });
        if (!current.ok) fail(`round ${round}: a cost entered in the org's actual currency was refused: ${current.error.slice(0, 200)}`);
        const listed2 = await ownerMust("query", "financeDealCosts:listDealCosts", { orgId: org2, applicationId: app2 });
        expectEqual(listed2.currency, after.currency, `round ${round}: the deal's currency`);
        if (listed2.fees.some((fee) => fee.currency !== after.currency)) {
          fail(`round ${round}: a cost line is denominated in a currency other than the org's: ${JSON.stringify(listed2.fees.map((f) => f.currency))}`);
        }
        expectEqual(listed2.summaryUnavailable, null, `round ${round}: summary availability`);
        rounds.push({ org2: String(org2), switchWon: switched.ok, currency: after.currency, lines: listed2.fees.length });
      }

      return {
        applicationId: String(applicationId),
        currency: denom.currency,
        minorUnitScale: m,
        probes: { sameScaleCode, otherScaleCode },
        refusals,
        replayReturnedSameId: true,
        lockRefusal: lock.error.slice(0, 160),
        orderingRounds: rounds,
        concurrencyScope: "two mutations issued without awaiting from one client; end-state consistency asserted per observed order; simultaneity not proven",
        commandsExercised: [
          "financeDealCosts.recordDealFee", "financeDealCosts.recordActualFeeAmount", "financeDealCosts.voidDealFee",
          "financeDealCosts.listDealCosts", "orgSettings.upsert", "organizations.create", "applications.createFromQuote",
        ],
      };
    }
  );

  // SCRUM-853: execute the native index and policy refusal on a real backend.
  // Last money fixture before P1 closes the period; no production data is used.
  await recordCase(results, "S853", "SCRUM-853: an owed automatic commission cannot be unlocked by switching to MANUAL", async () => {
    const me = await ownerMust("query", "users:getMe", {});
    const members = await ownerMust("query", "memberships:list", {
      orgId, paginationOpts: { numItems: 100, cursor: null },
    });
    if (!Array.isArray(members?.page) || members.isDone !== true) fail("S853 membership enumeration is unavailable or incomplete");
    const membership = members.page.find((row) => row.userId === me?._id);
    if (!me?._id || !membership?._id || !Number.isFinite(membership.commissionRate)) fail("S853 owner membership/rate is unavailable");
    const originalRate = membership.commissionRate;
    expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "MANUAL", "S853 initial effective policy");
    await ownerMust("mutation", "orgSettings:setCommissionMode", { orgId, commissionMode: "AUTO_MEMBER" });
    expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "AUTO_MEMBER", "S853 explicit automatic policy");
    const denom = await orgDenomination({ orgId, ownerMust });
    expectEqual(denom.currency, "JOD", "S853 certified denomination");
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const payable = chart.find((account) => account.systemKey === "COMMISSION_PAYABLE");
    if (!payable?._id) fail("S853 Commission Payable account is missing");
    const readPayable = async () => {
      const activity = await allAccountActivityLines({ orgId, ownerMust, accountId: payable._id });
      if (activity.account?._id !== payable._id) fail("S853 payable account read is unavailable");
      return activity;
    };
    const net = ({ lines }) => lines.reduce((sum, line) => {
      if (line.currency !== "JOD" || line.scale !== 3) fail("S853 payable line denomination is unavailable or incorrect");
      if (!Number.isFinite(line.creditMinor) || !Number.isFinite(line.debitMinor)) fail("S853 payable line amount is unavailable");
      return sum + line.creditMinor - line.debitMinor;
    }, 0);
    const before = await readPayable();
    await ownerMust("mutation", "memberships:updateCommissionRate", { orgId, membershipId: membership._id, commissionRate: 10 });
    try {
      const fx = await createOwnedCashCertificationQuote("s853", "commission-policy");
      await ownerMust("mutation", "deposits:create", {
        orgId, quoteId: fx.quoteId, amount: 12_500, method: "CASH", idempotencyKey: `rehearsal-s853-deposit-${fx.stamp}`,
      });
      const saleId = await ownerMust("mutation", "sales:create", {
        orgId, quoteId: fx.quoteId, vehicleId: fx.vehicleId, customerId: fx.customerId, salespersonId: me._id,
        salePrice: 12_500, saleDate: Date.now(), status: "COMPLETED", financingType: "CASH",
        idempotencyKey: `rehearsal-s853-sale-${fx.stamp}`,
      });
      const sale = await ownerMust("query", "sales:get", { orgId, saleId });
      expectEqual(sale?.status, "COMPLETED", "S853 completed sale");
      expectEqual(sale?.commissionAmount, 250, "S853 10% of the literal 2,500 JOD profit");
      if (sale.commissionPaidAt != null) fail("S853 commission was already paid");
      const accrued = await readPayable();
      expectEqual(net(accrued) - net(before), 250_000, "S853 posted Commission Payable increment");
      const edit = () => ownerCall("mutation", "sales:setCommissionAmount", { orgId, saleId, commissionAmount: 300 });
      const locked = await edit();
      expectRefusal(locked, "SALE_ALREADY_COMPLETED", "S853 automatic amount edit did not give the completed-sale lock");
      const transition = await ownerCall("mutation", "orgSettings:setCommissionMode", { orgId, commissionMode: "MANUAL" });
      expectRefusal(transition, "VALIDATION_FAILED", "S853 MANUAL transition did not give the outstanding-commission refusal",
        "Settle completed sale commissions before switching to manual mode.");
      expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "AUTO_MEMBER", "S853 refused policy stays automatic");
      const stillLocked = await edit();
      expectRefusal(stillLocked, "SALE_ALREADY_COMPLETED", "S853 amount unlocked after the refused policy change");
      const after = await ownerMust("query", "sales:get", { orgId, saleId });
      expectEqual(after?.commissionAmount, 250, "S853 original commission amount retained");
      if (after?.commissionPaidAt != null) fail("S853 refused operations marked commission paid");
      expectEqual(JSON.stringify((await readPayable()).lines), JSON.stringify(accrued.lines), "S853 refusal leaves payable journal lines unchanged");
      return { saleId: String(saleId), currency: "JOD", commissionAmount: 250, accruedMinor: 250_000,
        mode: "AUTO_MEMBER", transitionRefusal: transition.errorCode, amountRefusal: stillLocked.errorCode,
        commandsExercised: ["memberships.updateCommissionRate", "sales.create", "orgSettings.setCommissionMode", "sales.setCommissionAmount"] };
    } finally {
      await ownerMust("mutation", "memberships:updateCommissionRate", { orgId, membershipId: membership._id, commissionRate: originalRate });
      // Keep AUTO selected: the unpaid accrual above must refuse MANUAL. Later
      // cases do not require a mode reset; restore only the owner's original rate.
    }
  });

  await recordCase(results, "S811", "SCRUM-811: a pending sale cannot store another tenant's trade-in reference", async () => {
    const stamp = uuid();
    const foreignOrgId = await ownerMust("mutation", "organizations:create", { name: `QA TEST S811 ${stamp}` });
    const me = await ownerMust("query", "users:getMe", {});
    if (!me?._id) fail("S811 owner identity is unavailable");
    const customerId = await ownerMust("mutation", "customers:create", { orgId, firstName: "QA TEST", lastName: `S811-${stamp}` });
    const vehicle = async (tenant, tag, acquired = false) => createVehicleForRehearsal(ownerMust, {
      orgId: tenant, vin: `S811${uuid().replace(/-/g, "").slice(0, 13)}`.toUpperCase(),
      make: "Toyota", model: "Corolla", year: 2024, mileage: 10, color: "White",
      fuelType: "Gasoline", transmission: "Automatic", sourceType: "STOCK", status: "AVAILABLE", sellingPrice: 12_500,
      ...(acquired ? { purchasePrice: 10_000, purchasePaymentMethod: "CASH" } : {}),
      idempotencyKey: `rehearsal-s811-${tag}-${stamp}`,
    });
    const vehicleId = await vehicle(orgId, "sale", true);
    const ownTradeInId = await vehicle(orgId, "own");
    const foreignTradeInId = await vehicle(foreignOrgId, "foreign");
    const saleId = await ownerMust("mutation", "sales:createDraft", {
      orgId, vehicleId, customerId, salespersonId: me._id, salePrice: 12_500,
      saleDate: Date.now(), financingType: "CASH", idempotencyKey: `rehearsal-s811-draft-${stamp}`,
    });
    const read = async () => ({
      sale: await ownerMust("query", "sales:get", { orgId, saleId }),
      ownVehicle: await ownerMust("query", "vehicles:get", { orgId, vehicleId: ownTradeInId }),
      foreignVehicle: await ownerMust("query", "vehicles:get", { orgId: foreignOrgId, vehicleId: foreignTradeInId }),
      journals: await allJournalEntries({ orgId, ownerMust }),
    });
    const before = await read();
    expectEqual(before.sale?.status, "PENDING", "S811 constructed draft state");
    if (!before.ownVehicle || !before.foreignVehicle) fail("S811 trade-in fixtures are unreadable");
    const refused = await ownerCall("mutation", "sales:update", { orgId, saleId, tradeInVehicleId: foreignTradeInId, tradeInValue: 0 });
    const after = await read();
    expectEqual(JSON.stringify(after), JSON.stringify(before), "S811 refused update leaves public sale, vehicles and journals unchanged");
    if (refused?.ok !== false || !String(refused.error).includes("Trade-in vehicle not found in this organization.")) {
      fail("S811 foreign trade-in did not give the expected ownership refusal");
    }
    await ownerMust("mutation", "sales:update", { orgId, saleId, tradeInVehicleId: ownTradeInId, tradeInValue: 0 });
    const valid = await read();
    expectEqual(valid.sale?.status, "PENDING", "S811 valid update retains draft state");
    expectEqual(valid.sale?.tradeInVehicleId, ownTradeInId, "S811 valid same-org reference persisted");
    expectEqual(valid.sale?.tradeInValue, 0, "S811 zero-value metadata persisted");
    for (const field of ["ownVehicle", "foreignVehicle", "journals"]) {
      expectEqual(JSON.stringify(valid[field]), JSON.stringify(before[field]), `S811 valid metadata update leaves ${field} unchanged`);
    }
    return { saleId: String(saleId), foreignOrgId: String(foreignOrgId), refused: true, sameOrgAccepted: true,
      scope: "pending zero-value metadata; caller owns both organizations; public sale/vehicle/journal readbacks; no completion or historical repair",
      commandsExercised: ["organizations.create", "vehicles.create", "sales.createDraft", "sales.update", "sales.get", "vehicles.get"] };
  });

  // ── CC-CASH — SCRUM-760 / SCRUM-486: vehicles.correctAcquisitionCost, CASH_REFUND ──
  //
  // Owner ruling 2026-10-19: correcting a car's purchase cost is indispensable for the pilot, so it is certified on
  // a real backend, not only in the convex-test harness. Every expected figure is a literal taken from the harness
  // cell "CC-CASH" in `convex/scrum486Certification.test.ts`: a car bought for 12,500 JOD cash, corrected to 9,800,
  // so 2,700 JOD returns to cash and leaves Vehicle Inventory; the corrected cost is what the sale recognises
  // (COGS 9,800, margin 2,700); a SOLD car's cost can no longer be corrected, and the refusal writes nothing.
  // Only public mutations and queries are used. The car's later sale uses the pilot cash path (full price held as a
  // deposit first, SCRUM-802), exactly as M486C1 does.
  await recordCase(results, "CC-CASH", "SCRUM-760: a CASH_REFUND cost correction on an unsold owned car lowers cost, Vehicle Inventory and cash by the same amount; a sold car is refused with nothing written", async () => {
    // The in-memory model backend implements no cost correction. Like U-RET this runs only where the actual native
    // context (two real identities) exists; a model run reports it UNPROVEN rather than green.
    if (!ctx.config?.salesEmail || !ctx.config?.approverEmail) {
      return unproven("CC-CASH actual native context unavailable");
    }
    const { fromDate, toDate, reportArgs } = await ownedCashJodWindow({ caseId: "CC-CASH", orgId, ownerMust });
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
    const { keyOf, accountOf } = await chartIndex({ orgId, ownerMust });
    for (const [key, code] of [
      ["CASH_ON_HAND", "1100"], ["VEHICLE_INVENTORY", "1400"], ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "1200"],
      ["CUSTOMER_DEPOSITS_LIABILITY", "2100"], ["SALES_REVENUE", "4100"], ["COST_OF_VEHICLES_SOLD", "5100"],
    ]) {
      expectEqual(chart.find((a) => a.systemKey === key)?.code, code, `CC-CASH chart code ${key}`);
      if (!accountOf.get(key)) unproven(`CC-CASH chart account ${key} is unavailable`);
    }
    const deltasOf = (entries) => new Map(entries.map(([key, amount]) =>
      [JSON.stringify([String(accountOf.get(key)), "JOD"]), amount]));
    const netOf = (report, key) => (report?.rows ?? [])
      .filter((r) => String(r.accountId) === String(accountOf.get(key)) && r.currency === "JOD")
      .reduce((sum, r) => sum + r.netMinor, 0);
    const trial = () => ownerMust("query", "accountingReports:trialBalance", { orgId, toDate });
    const stillThisMonth = (what) => {
      if (Date.now() > toDate || Date.now() < fromDate) unproven(`CC-CASH crossed its UTC accounting month during ${what}`);
    };

    const openingBalance = await trial();
    const openingIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    const openingEntries = await allJournalEntries({ orgId, ownerMust });

    // A car bought for 12,500 JOD in cash through the public door: Dr Vehicle Inventory / Cr Cash 12,500.
    const customerId = await ownerMust("mutation", "customers:create", {
      orgId, firstName: "Certification", lastName: `costfix-${stamp}`,
    });
    const vin = `RHSCC0${uuid().replace(/-/g, "").slice(0, 11)}`.toUpperCase();
    const vehicleId = await createVehicleForRehearsal(ownerMust, {
      orgId, vin, make: "Toyota", model: "Camry-CC", year: 2022,
      mileage: 800, color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
      sellingPrice: 12_500, sourceType: "STOCK", status: "AVAILABLE",
      purchasePrice: 12_500, purchasePaymentMethod: "CASH",
      idempotencyKey: `rehearsal-cc-cash-vehicle-${stamp}`,
    });
    stillThisMonth("the purchase");
    const acquisition = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicles", sourceId: vehicleId, eventType: "VEHICLE_ACQUIRED",
    });
    expectExactLines(acquisition.lines, keyOf, [
      { key: "VEHICLE_INVENTORY", debitMinor: 12_500_000 },
      { key: "CASH_ON_HAND", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "CC-CASH owned vehicle acquisition" });
    const boughtBalance = await trial();
    expectSameAccountBalances(openingBalance, boughtBalance, "CC-CASH purchase moves only cash and inventory",
      deltasOf([["CASH_ON_HAND", -12_500_000], ["VEHICLE_INVENTORY", 12_500_000]]));

    const readVehicle = () => ownerMust("query", "vehicles:get", { orgId, vehicleId });
    const readContext = () => ownerMust("query", "vehicles:getAcquisitionCostCorrectionContext", { orgId, vehicleId });
    const bought = await readVehicle();
    expectEqual(bought?.purchasePrice, 12_500, "CC-CASH purchase price before the correction");
    expectEqual(bought?.status, "AVAILABLE", "CC-CASH car is unsold before the correction");
    const boughtContext = await readContext();
    expectEqual(boughtContext?.blockedReason, null, "CC-CASH correction is open on an unsold owned car");
    expectEqual(boughtContext?.originalPaymentMethod, "CASH", "CC-CASH original payment method");
    if (!Array.isArray(boughtContext?.allowedTypes) || !boughtContext.allowedTypes.includes("CASH_REFUND")) {
      fail("CC-CASH a cash-paid owned car does not offer the CASH_REFUND correction");
    }
    expectEqual(boughtContext?.corrections?.length, 0, "CC-CASH no correction exists before the first one");

    // Every readback a refusal must leave untouched: all balances, the journal census, the whole vehicle row and its
    // correction history. A refusal that wrote anything shows up in one of these.
    const snapshot = async () => ({
      balance: await trial(),
      entries: await allJournalEntries({ orgId, ownerMust }),
      vehicle: await readVehicle(),
      context: await readContext(),
    });
    const expectNothingWritten = async (before, what) => {
      const after = await snapshot();
      expectSameAccountBalances(before.balance, after.balance, `${what} leaves every account balance`);
      expectOnlyJournalEntriesAdded(before.entries, after.entries, [], `${what} posts no journal entry`);
      expectEqual(JSON.stringify(after.vehicle), JSON.stringify(before.vehicle), `${what} leaves the vehicle row`);
      expectEqual(JSON.stringify(after.context.corrections), JSON.stringify(before.context.corrections),
        `${what} leaves the correction history`);
    };
    const correct = (over = {}) => ownerCall("mutation", "vehicles:correctAcquisitionCost", {
      orgId, vehicleId, newCost: 9_800, reason: "Supplier invoice was for 9,800.",
      correctionType: "CASH_REFUND", paymentMethod: "CASH", ...over,
    });

    // Refusals on the unsold car, each with nothing written (harness cell CC-CASH).
    for (const [what, over, code] of [
      ["CC-CASH an unchanged cost", { newCost: 12_500 }, "COST_CORRECTION_NO_CHANGE"],
      ["CC-CASH a cost with sub-minor-unit precision", { newCost: 9_800.0004 }, "COST_CORRECTION_INVALID_AMOUNT"],
      ["CC-CASH a payable-only type on a cash-paid car", { correctionType: "SUPPLIER_INVOICE_ERROR" }, "COST_CORRECTION_TYPE_NOT_ALLOWED"],
      ["CC-CASH a restatement of an open-period purchase",
        { correctionType: "PRIOR_PERIOD_RESTATEMENT", paymentMethod: undefined }, "COST_CORRECTION_RESTATEMENT_PERIOD_OPEN"],
    ]) {
      const before = await snapshot();
      expectRefusal(await correct(over), code, `${what} was not refused with ${code}`);
      await expectNothingWritten(before, what);
    }

    // 12,500 -> 9,800: 2,700 comes back to the cash drawer and leaves inventory.
    const refunded = await correct();
    if (!refunded.ok) fail(`CC-CASH the cash-refund correction was refused: ${refunded.error}`);
    expectEqual(refunded.value?.previousCost, 12_500, "CC-CASH reported previous cost");
    expectEqual(refunded.value?.newCost, 9_800, "CC-CASH reported new cost");
    stillThisMonth("the correction");
    const corrected = await readVehicle();
    expectEqual(corrected?.purchasePrice, 9_800, "CC-CASH corrected vehicle cost");
    expectEqual(corrected?.status, "AVAILABLE", "CC-CASH the correction does not change availability");
    const correctedContext = await readContext();
    expectEqual(correctedContext?.corrections?.length, 1, "CC-CASH exactly one correction recorded");
    expectEqual(correctedContext.corrections[0]?.previousCost, 12_500, "CC-CASH recorded previous cost");
    expectEqual(correctedContext.corrections[0]?.newCost, 9_800, "CC-CASH recorded new cost");
    expectEqual(correctedContext.corrections[0]?.correctionType, "CASH_REFUND", "CC-CASH recorded correction type");
    const correction = await eventAndJournal({
      orgId, ownerMust, sourceType: "vehicleCostCorrections", sourceId: "", eventType: "VEHICLE_ACQUISITION_COST_CORRECTED",
      pick: (e) => e.sourceType === "vehicleCostCorrections" && String(e.sourceId).startsWith(`${vehicleId}_`),
    });
    expectExactLines(correction.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 2_700_000 },
      { key: "VEHICLE_INVENTORY", creditMinor: 2_700_000 },
    ], { currency: "JOD", decimals: 3, what: "CC-CASH cost correction" });
    for (const line of correction.lines) {
      expectEqual(String(line.vehicleId), String(vehicleId), "CC-CASH correction vehicle dimension");
    }
    const correctedBalance = await trial();
    expectSameAccountBalances(openingBalance, correctedBalance, "CC-CASH correction lowers cash outflow and inventory together",
      deltasOf([["CASH_ON_HAND", -9_800_000], ["VEHICLE_INVENTORY", 9_800_000]]));
    const correctedEntries = await allJournalEntries({ orgId, ownerMust });
    expectOnlyJournalEntriesAdded(openingEntries, correctedEntries,
      [acquisition.entry._id, correction.entry._id], "CC-CASH unexpected journal entry");
    const correctedIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    for (const field of ["totalRevenue", "totalCogs", "grossProfit", "netIncome"]) {
      expectEqual(correctedIncome?.[field], openingIncome?.[field], `CC-CASH a cost correction moves no income ${field}`);
    }
    // A repeat of the same correction is a convergent refusal, never a second posting.
    const beforeRepeat = await snapshot();
    expectRefusal(await correct(), "COST_CORRECTION_NO_CHANGE", "CC-CASH repeating the correction was not refused as no change");
    await expectNothingWritten(beforeRepeat, "CC-CASH a repeated correction");

    // The corrected cost is what the sale recognises: COGS 9,800, margin 2,700 (pilot cash path: full deposit first).
    const quoteId = await ownerMust("mutation", "quotes:saveQuote", {
      orgId, customerId, vehicleId, mode: "CASH", vehiclePrice: 12_500, downPayment: 0, termMonths: 0,
    });
    const depositId = await ownerMust("mutation", "deposits:create", {
      orgId, quoteId, amount: 12_500, method: "CASH", idempotencyKey: `rehearsal-cc-cash-deposit-${stamp}`,
    });
    const me = await ownerMust("query", "users:getMe", {});
    if (!me?._id) unproven("CC-CASH has no authenticated salesperson identity");
    const { saleId } = await completeOwnedCashCertificationSale({
      caseId: "CC-CASH", quoteId, vehicleId, customerId, salespersonId: me._id,
      stamp, fromDate, toDate, monthBoundaryDescription: "the sale",
    });
    // The deposit, the sale and the deposit application are the ONLY postings of this phase. Each is found by its own
    // source, its lines are exact, and the census below proves nothing else (not even a pair that nets to zero) was added.
    const receipt = await eventAndJournal({
      orgId, ownerMust, sourceType: "deposits", sourceId: depositId, eventType: "DEPOSIT_RECEIVED",
    });
    expectExactLines(receipt.lines, keyOf, [
      { key: "CASH_ON_HAND", debitMinor: 12_500_000 },
      { key: "CUSTOMER_DEPOSITS_LIABILITY", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "CC-CASH deposit receipt", customerId });
    const salePosting = await eventAndJournal({
      orgId, ownerMust, sourceType: "sales", sourceId: saleId, eventType: "SALE_COMPLETED",
    });
    expectExactLines(salePosting.lines, keyOf, [
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", debitMinor: 12_500_000 },
      { key: "SALES_REVENUE", creditMinor: 12_500_000 },
      { key: "COST_OF_VEHICLES_SOLD", debitMinor: 9_800_000 },
      { key: "VEHICLE_INVENTORY", creditMinor: 9_800_000 },
    ], { currency: "JOD", decimals: 3, what: "CC-CASH sale at the corrected cost" });
    const application = await eventAndJournal({
      orgId, ownerMust, sourceType: "depositApplications", sourceId: `${depositId}:${vehicleId}`, eventType: "DEPOSIT_APPLIED",
    });
    expectExactLines(application.lines, keyOf, [
      { key: "CUSTOMER_DEPOSITS_LIABILITY", debitMinor: 12_500_000 },
      { key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", creditMinor: 12_500_000 },
    ], { currency: "JOD", decimals: 3, what: "CC-CASH deposit application", customerId });
    expectOnlyJournalEntriesAdded(correctedEntries, await allJournalEntries({ orgId, ownerMust }),
      [receipt.entry._id, salePosting.entry._id, application.entry._id], "CC-CASH unexpected journal entry after the sale");
    const soldBalance = await trial();
    // Whole chart, from the corrected books: cash takes the 12,500 deposit, inventory releases the remaining 9,800,
    // revenue and COGS are recognised. The deposit liability and the receivable net to zero; every other account,
    // including balance-sheet-only ones, must be unchanged.
    expectSameAccountBalances(correctedBalance, soldBalance, "CC-CASH the sale moves only the expected accounts across the whole chart",
      deltasOf([["CASH_ON_HAND", 12_500_000], ["VEHICLE_INVENTORY", -9_800_000],
        ["SALES_REVENUE", 12_500_000], ["COST_OF_VEHICLES_SOLD", 9_800_000]]));
    for (const [key, delta] of [
      // Cash: -12,500 purchase + 2,700 refund + 12,500 deposit = +2,700, the margin. Inventory is fully released
      // (12,500 - 2,700 - 9,800). The deposit settled the invoice, so no receivable and no deposit liability remain.
      ["CASH_ON_HAND", 2_700_000], ["VEHICLE_INVENTORY", 0], ["ACCOUNTS_RECEIVABLE_CUSTOMERS", 0],
      ["CUSTOMER_DEPOSITS_LIABILITY", 0], ["SALES_REVENUE", 12_500_000], ["COST_OF_VEHICLES_SOLD", 9_800_000],
    ]) {
      expectEqual(netOf(soldBalance, key) - netOf(openingBalance, key), delta, `CC-CASH sold trial balance ${key}`);
    }
    const soldIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    for (const [field, delta] of [
      ["totalRevenue", 12_500_000], ["totalCogs", 9_800_000], ["grossProfit", 2_700_000], ["netIncome", 2_700_000],
    ]) {
      expectEqual(soldIncome?.[field] - openingIncome?.[field], delta, `CC-CASH sold public income ${field}`);
    }

    // Once sold the cost is no longer correctable here: refused with its own code, nothing changes.
    const sold = await readVehicle();
    expectEqual(sold?.status, "SOLD", "CC-CASH the car is sold");
    expectEqual(sold?.purchasePrice, 9_800, "CC-CASH sold car keeps the corrected cost");
    expectEqual((await readContext())?.blockedReason, "SOLD", "CC-CASH the correction context reports the car as sold");
    const beforeSoldRefusal = await snapshot();
    expectRefusal(await correct({ newCost: 9_000 }), "COST_CORRECTION_SOLD",
      "CC-CASH sold-car correction was not refused with COST_CORRECTION_SOLD");
    await expectNothingWritten(beforeSoldRefusal, "CC-CASH sold-car correction");
    const finalIncome = await ownerMust("query", "accountingReports:incomeStatement", reportArgs);
    for (const field of ["totalRevenue", "totalCogs", "grossProfit", "netIncome"]) {
      expectEqual(finalIncome?.[field], soldIncome?.[field], `CC-CASH the refused sold-car correction moves no income ${field}`);
    }
    return { vehicleId: String(vehicleId), saleId: String(saleId), currency: "JOD",
      previousCostMinor: 12_500_000, correctedCostMinor: 9_800_000, refundedToCashMinor: 2_700_000,
      cogsMinor: 9_800_000, marginMinor: 2_700_000, correctionJournalEntryId: String(correction.entry._id),
      commandsExercised: ["vehicles.create", "vehicles.correctAcquisitionCost", "quotes.saveQuote", "deposits.create", "sales.create"],
      reportsRead: ["vehicles.get", "vehicles.getAcquisitionCostCorrectionContext", "accountingLedger.listJournalEntries",
        "accountingLedger.listAccountingEvents", "accountingLedger.getJournalEntry", "accountingReports.trialBalance",
        "accountingReports.incomeStatement"] };
  });

  // ── SUP-* — the supplier settlement doors (SCRUM-869 S1b, owner ruling SCRUM-869#c23881) ──
  //
  // Supplier payable payment, consignment margin receipt and supplier cost-recovery receipt are IN the pilot and
  // must be certified on a real backend; every reversal and correction door for the three refuses server-side.
  // Every expected figure is a literal from the harness cells in `convex/supplierSettlementCertification.test.ts`
  // (payable 8,000: 3,000 then 5,000; margin 7,000: 2,000 then 5,000; recovery 200: 80 then 120). Only public
  // mutations and queries are used, and the movement is read from the GL itself: the net (debit minus credit) of
  // AP-Suppliers 2400, Receivable-from-Suppliers 1240 and cash, before and after each call.
  const supNet = async (key) => {
    const { accountOf } = await chartIndex({ orgId, ownerMust });
    const accountId = accountOf.get(key);
    if (!accountId) unproven(`SUP chart account ${key} is unavailable`);
    const { lines } = await allAccountActivityLines({ orgId, ownerMust, accountId });
    return lines.reduce((sum, l) => sum + (l.debitMinor ?? 0) - (l.creditMinor ?? 0), 0);
  };
  const supNets = async () => ({
    ap: await supNet("ACCOUNTS_PAYABLE_SUPPLIERS"),
    recv: await supNet("RECEIVABLE_FROM_SUPPLIERS"),
    cash: await supNet("CASH_ON_HAND"),
  });
  const expectNetMoved = (before, after, delta, what) => {
    for (const k of ["ap", "recv", "cash"]) {
      expectEqual(after[k] - before[k], delta[k] ?? 0, `${what}: net movement of ${k}`);
    }
  };
  const supVin = (tag) => `RHS${tag}${uuid().replace(/-/g, "").slice(0, 12)}`.toUpperCase();
  const supCar = (tag, stamp, extra) => createVehicleForRehearsal(ownerMust, {
    orgId, vin: supVin(tag), make: "Toyota", model: `Camry-${tag}`, year: 2022, mileage: 800, color: "Blue",
    fuelType: "Gasoline", transmission: "Automatic", status: "AVAILABLE",
    idempotencyKey: `rehearsal-${tag.toLowerCase()}-vehicle-${stamp}`, ...extra,
  });
  const supSupplier = async (tag, stamp) => {
    const res = await ownerMust("mutation", "suppliers:create", {
      orgId,
      idempotencyKey: `rehearsal-${tag.toLowerCase()}-supplier-${stamp}`,
      displayName: `Rehearsal Supplier ${tag}-${stamp}`,
    });
    return res.supplierId;
  };
  const supSourcedCar = async (tag, stamp) => {
    const sourcedSupplierId = await supSupplier(tag, stamp);
    return supCar(tag, stamp, {
      sellingPrice: 22_000, sourceType: "SOURCED", sourcedSupplierId,
      sourcedFromName: `Rehearsal Supplier ${tag}-${stamp}`, sourceCost: 15_000,
    });
  };
  const supOnAccountCar = async (tag, stamp, price) => {
    const purchaseSupplierId = await supSupplier(tag, stamp);
    return supCar(tag, stamp, {
      sellingPrice: price + 4_000, sourceType: "STOCK", purchasePrice: price, purchasePaymentMethod: "ON_ACCOUNT",
      purchaseSupplierId, purchaseSupplierName: `Rehearsal Supplier ${tag}-${stamp}`,
    });
  };
  const supPayableOf = async (vehicleId) => {
    const rows = await ownerMust("query", "sourcingPayables:list", { orgId });
    const mine = (rows ?? []).filter((r) => String(r.vehicleId) === String(vehicleId));
    expectEqual(mine.length, 1, "supplier payables for this car");
    return mine[0];
  };
  const supRecoveryOf = async (expenseId) => {
    const page = await ownerMust("query", "supplierCostRecoveries:list", { orgId });
    const mine = (page?.items ?? []).filter((r) => String(r.expenseId) === String(expenseId));
    expectEqual(mine.length, 1, "supplier cost recoveries for this expense");
    return mine[0];
  };
  // `supplierCostRecoveries.recordReceipt` requires `receivedDate`: a past instant that is not before the cost
  // posting (the expense below is dated 60 s ago). Taken ONCE per case, after the cost exists, and reused for every
  // call of that case, because a replay under the same idempotency key must carry the same inputs (SCRUM-869 F2).
  const supReceivedDate = () => Date.now() - 5_000;
  const supPayCost = async (tag, stamp, vehicleId, amount) => ownerMust("mutation", "expenses:create", {
    orgId, vehicleId, title: `Rehearsal supplier cost ${tag}-${stamp}`, amount, date: Date.now() - 60_000,
    category: "TRANSPORT", status: "PAID", paymentMethod: "CASH", costBearer: "SUPPLIER",
    vendorSupplierId: await supSupplier(`${tag}-garage`, stamp),
    idempotencyKey: `rehearsal-${tag.toLowerCase()}-expense-${stamp}`,
  });

  await recordCase(results, "SUP-PAY", "SCRUM-869: a supplier payable is paid in part and then in full; each payment debits AP-Suppliers and credits cash by exactly the amount, a replay posts once, an over-payment writes nothing", async () => {
    const { minorPerMajor: scale, currency } = await orgDenomination({ orgId, ownerMust });
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const vehicleId = await supOnAccountCar("SP", stamp, 8_000);
    const payable = await supPayableOf(vehicleId);
    expectEqual(payable.amountDue, 8_000, "payable amount for an 8,000 ON_ACCOUNT car");
    const payArgs = { orgId, payableId: payable._id, paymentMethod: "CASH" };
    const start = await supNets();

    await ownerMust("mutation", "sourcingPayables:recordPartialPayment", { ...payArgs, amount: 3_000, idempotencyKey: `rehearsal-sp-part-${stamp}` });
    const afterPart = await supNets();
    expectNetMoved(start, afterPart, { ap: 3_000 * scale, cash: -3_000 * scale }, "SUP-PAY 3,000 instalment");
    const part = await supPayableOf(vehicleId);
    expectEqual(part.status, "PARTIALLY_PAID", "payable status after 3,000");
    expectEqual(part.amountPaid, 3_000, "payable amountPaid after 3,000");

    // The same key again posts nothing; 5,000.001 would pay more than is owed and is refused with nothing written.
    const replay = await ownerCall("mutation", "sourcingPayables:recordPartialPayment", { ...payArgs, amount: 3_000, idempotencyKey: `rehearsal-sp-part-${stamp}` });
    if (!replay.ok) fail(`replaying the 3,000 instalment under the same key was refused: ${String(replay.error).slice(0, 200)}`);
    const over = await ownerCall("mutation", "sourcingPayables:recordPartialPayment", { ...payArgs, amount: 5_000.001, idempotencyKey: `rehearsal-sp-over-${stamp}` });
    if (over.ok) fail("paying 5,000.001 against 5,000 still owed was ACCEPTED");
    expectNetMoved(afterPart, await supNets(), {}, "SUP-PAY a replay and a refused over-payment");
    expectEqual((await supPayableOf(vehicleId)).amountPaid, 3_000, "payable amountPaid after the replay and the refusal");

    await ownerMust("mutation", "sourcingPayables:markPaid", { ...payArgs, idempotencyKey: `rehearsal-sp-full-${stamp}` });
    expectNetMoved(afterPart, await supNets(), { ap: 5_000 * scale, cash: -5_000 * scale }, "SUP-PAY the remaining 5,000");
    const paid = await supPayableOf(vehicleId);
    expectEqual(paid.status, "PAID", "payable status after settling");
    expectEqual(paid.amountPaid, 8_000, "payable amountPaid after settling");
    const again = await ownerCall("mutation", "sourcingPayables:markPaid", { ...payArgs, idempotencyKey: `rehearsal-sp-again-${stamp}` });
    if (again.ok) fail("settling an already PAID payable a second time was ACCEPTED");
    expectNetMoved(start, await supNets(), { ap: 8_000 * scale, cash: -8_000 * scale }, "SUP-PAY the whole payable");
    return { vehicleId: String(vehicleId), payableId: String(payable._id), currency, paidMinor: 8_000 * scale,
      commandsExercised: ["vehicles.create (ON_ACCOUNT)", "sourcingPayables.recordPartialPayment", "sourcingPayables.markPaid"] };
  });

  await recordCase(results, "SUP-MARGIN", "SCRUM-869: a consignment margin claim (DIRECT_TO_SUPPLIER sale) is collected in part and then in full; each receipt debits cash and credits Receivable-from-Suppliers by exactly the amount, an over-receipt writes nothing", async () => {
    const { minorPerMajor: scale, currency } = await orgDenomination({ orgId, ownerMust });
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const vehicleId = await supSourcedCar("SM", stamp);
    const customerId = await ownerMust("mutation", "customers:create", { orgId, firstName: "Rehearsal", lastName: `sm-${stamp}` });
    const me = await ownerMust("query", "users:getMe", {});
    if (!me?._id) fail("users:getMe returned no user for the OWNER token — the sale has no salesperson to name");
    const saleId = await ownerMust("mutation", "sales:create", {
      orgId, vehicleId, customerId, salespersonId: me._id, salePrice: 22_000, saleDate: Date.now(),
      status: "COMPLETED", financingType: "CASH", supplierSettlementRoute: "DIRECT_TO_SUPPLIER",
      idempotencyKey: `rehearsal-sm-sale-${stamp}`,
    });
    const claimOf = async () => {
      const page = await ownerMust("query", "supplierReceivables:list", { orgId });
      const mine = (page?.items ?? []).filter((r) => String(r.vehicleId) === String(vehicleId));
      expectEqual(mine.length, 1, "margin claims for this car");
      return mine[0];
    };
    const claim = await claimOf();
    expectEqual(claim.amountDue, 7_000, "margin claim = sale price 22,000 less the supplier's 15,000");
    const recvArgs = { orgId, receivableId: claim._id, receiptMethod: "CASH" };
    const start = await supNets();

    await ownerMust("mutation", "supplierReceivables:recordReceipt", { ...recvArgs, amount: 2_000, idempotencyKey: `rehearsal-sm-part-${stamp}` });
    const afterPart = await supNets();
    expectNetMoved(start, afterPart, { recv: -2_000 * scale, cash: 2_000 * scale }, "SUP-MARGIN 2,000 receipt");
    const part = await claimOf();
    expectEqual(part.status, "PARTIALLY_PAID", "claim status after 2,000");
    expectEqual(part.remainingAmount, 5_000, "claim remaining after 2,000");

    const replay = await ownerCall("mutation", "supplierReceivables:recordReceipt", { ...recvArgs, amount: 2_000, idempotencyKey: `rehearsal-sm-part-${stamp}` });
    if (!replay.ok) fail(`replaying the 2,000 receipt under the same key was refused: ${String(replay.error).slice(0, 200)}`);
    const over = await ownerCall("mutation", "supplierReceivables:recordReceipt", { ...recvArgs, amount: 5_000.001, idempotencyKey: `rehearsal-sm-over-${stamp}` });
    if (over.ok) fail("receiving 5,000.001 against 5,000 still owed was ACCEPTED");
    expectNetMoved(afterPart, await supNets(), {}, "SUP-MARGIN a replay and a refused over-receipt");

    await ownerMust("mutation", "supplierReceivables:recordReceipt", { ...recvArgs, amount: 5_000, idempotencyKey: `rehearsal-sm-full-${stamp}` });
    expectNetMoved(start, await supNets(), { recv: -7_000 * scale, cash: 7_000 * scale }, "SUP-MARGIN the whole margin");
    const done = await claimOf();
    expectEqual(done.status, "PAID", "claim status after collecting it all");
    expectEqual(done.remainingAmount, 0, "claim remaining after collecting it all");
    return { saleId: String(saleId), vehicleId: String(vehicleId), currency, collectedMinor: 7_000 * scale,
      commandsExercised: ["vehicles.create (SOURCED)", "sales.create (DIRECT_TO_SUPPLIER)", "supplierReceivables.recordReceipt"] };
  });

  await recordCase(results, "SUP-RECOVERY", "SCRUM-869: a supplier cost recovery (200) is received in part and then in full; each receipt debits cash and credits Receivable-from-Suppliers by exactly the amount, an over-receipt writes nothing", async () => {
    const { minorPerMajor: scale, currency } = await orgDenomination({ orgId, ownerMust });
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const vehicleId = await supSourcedCar("SC", stamp);
    const before = await supNets();
    const expenseId = await supPayCost("SC", stamp, vehicleId, 200);
    const recovery = await supRecoveryOf(expenseId);
    expectEqual(recovery.amountDueMinor, 200 * scale, "recovery amount for a 200 supplier-borne cost");
    const start = await supNets();
    expectNetMoved(before, start, { recv: 200 * scale, cash: -200 * scale }, "SUP-RECOVERY the supplier-borne cost and its claim");
    const recvArgs = { orgId, recoveryId: recovery._id, method: "CASH", receivedDate: supReceivedDate() };

    await ownerMust("mutation", "supplierCostRecoveries:recordReceipt", { ...recvArgs, amountMinor: 80 * scale, idempotencyKey: `rehearsal-sc-part-${stamp}` });
    const afterPart = await supNets();
    expectNetMoved(start, afterPart, { recv: -80 * scale, cash: 80 * scale }, "SUP-RECOVERY 80 receipt");
    const part = await supRecoveryOf(expenseId);
    expectEqual(part.status, "PARTIALLY_RECOVERED", "recovery status after 80");
    expectEqual(part.remainingMinor, 120 * scale, "recovery remaining after 80");

    const replay = await ownerCall("mutation", "supplierCostRecoveries:recordReceipt", { ...recvArgs, amountMinor: 80 * scale, idempotencyKey: `rehearsal-sc-part-${stamp}` });
    if (!replay.ok) fail(`replaying the 80 receipt under the same key was refused: ${String(replay.error).slice(0, 200)}`);
    const over = await ownerCall("mutation", "supplierCostRecoveries:recordReceipt", { ...recvArgs, amountMinor: 130 * scale, idempotencyKey: `rehearsal-sc-over-${stamp}` });
    if (over.ok) fail("receiving 130 against 120 still outstanding was ACCEPTED");
    expectNetMoved(afterPart, await supNets(), {}, "SUP-RECOVERY a replay and a refused over-receipt");

    await ownerMust("mutation", "supplierCostRecoveries:recordReceipt", { ...recvArgs, amountMinor: 120 * scale, idempotencyKey: `rehearsal-sc-full-${stamp}` });
    expectNetMoved(start, await supNets(), { recv: -200 * scale, cash: 200 * scale }, "SUP-RECOVERY the whole recovery");
    const done = await supRecoveryOf(expenseId);
    expectEqual(done.status, "RECOVERED", "recovery status after receiving it all");
    expectEqual(done.remainingMinor, 0, "recovery remaining after receiving it all");
    const extra = await ownerCall("mutation", "supplierCostRecoveries:recordReceipt", { ...recvArgs, amountMinor: 1, idempotencyKey: `rehearsal-sc-extra-${stamp}` });
    if (extra.ok) fail("one more minor unit against a fully RECOVERED cost was ACCEPTED");
    return { expenseId: String(expenseId), vehicleId: String(vehicleId), currency, recoveredMinor: 200 * scale,
      commandsExercised: ["vehicles.create (SOURCED)", "expenses.create (costBearer SUPPLIER)", "supplierCostRecoveries.recordReceipt"] };
  });

  await recordCase(results, "SUP-REFUSALS", "SCRUM-869: reversing a recovery receipt, reversing a supplier-borne expense and correcting an unpaid supplier payable are each refused with a pilot containment code and change nothing", async () => {
    const stamp = `${Date.now().toString(36)}-${uuid().slice(0, 8)}`;
    const sourcedId = await supSourcedCar("SR", stamp);
    const expenseId = await supPayCost("SR", stamp, sourcedId, 200);
    const recovery = await supRecoveryOf(expenseId);
    const { minorPerMajor: scale } = await orgDenomination({ orgId, ownerMust });
    await ownerMust("mutation", "supplierCostRecoveries:recordReceipt", {
      orgId, recoveryId: recovery._id, method: "CASH", amountMinor: 80 * scale, receivedDate: supReceivedDate(), idempotencyKey: `rehearsal-sr-receipt-${stamp}`,
    });
    const onAccountId = await supOnAccountCar("SX", stamp, 12_500);
    const payable = await supPayableOf(onAccountId);

    const readState = async () => {
      const receipts = await ownerMust("query", "supplierCostRecoveries:listReceipts", { orgId, recoveryId: recovery._id });
      const events = await ownerMust("query", "accountingLedger:listAccountingEvents", { orgId, limit: 200 });
      const car = await ownerMust("query", "vehicles:get", { orgId, vehicleId: onAccountId });
      const nowPayable = await supPayableOf(onAccountId);
      const nowRecovery = await supRecoveryOf(expenseId);
      return JSON.stringify({
        nets: await supNets(),
        receipts: (receipts ?? []).map((r) => [String(r._id), r.status, r.amountMinor]).sort((a, b) => a[0].localeCompare(b[0])),
        events: (events ?? []).map((e) => String(e._id)).sort((a, b) => a.localeCompare(b)),
        carCost: car?.purchasePrice ?? null,
        payable: [nowPayable.amountDue, nowPayable.amountPaid, nowPayable.status],
        recovery: [nowRecovery.amountRecoveredMinor, nowRecovery.status],
      });
    };
    const receipts = await ownerMust("query", "supplierCostRecoveries:listReceipts", { orgId, recoveryId: recovery._id });
    const liveReceipt = (receipts ?? []).find((r) => r.status === "LIVE");
    if (!liveReceipt) fail("the 80 receipt is not listed as LIVE before the reversal is attempted");

    const before = await readState();
    const refusals = [
      ["supplierCostRecoveries:reverseReceipt", { orgId, receiptId: liveReceipt._id, reason: "Rehearsal reversal", idempotencyKey: `rehearsal-sr-rev-${stamp}` }, "SUPPLIER_RECEIPT_REVERSAL_PILOT_DISABLED"],
      ["expenses:reverseExpense", { orgId, expenseId, reason: "Rehearsal reversal" }, "SUPPLIER_COST_EXPENSE_REVERSAL_PILOT_DISABLED"],
      ["vehicles:correctAcquisitionCost", { orgId, vehicleId: onAccountId, newCost: 9_800, reason: "Supplier invoice was wrong", correctionType: "SUPPLIER_INVOICE_ERROR" }, "SUPPLIER_PAYABLE_CORRECTION_PILOT_DISABLED"],
    ];
    for (const [fnPath, args, code] of refusals) {
      const result = await ownerCall("mutation", fnPath, args);
      if (result.ok) fail(`${fnPath} was ACCEPTED, but the pilot blocks that door server-side`);
      expectEqual(result.errorCode, code, `${fnPath} refusal code`);
    }
    if ((await readState()) !== before) fail("a refused supplier reversal or correction changed the receipts, the events, the cost, the payable, the recovery or the ledger");
    expectEqual(payable.amountDue, 12_500, "the unpaid payable amount the refused correction left alone");
    return { refusals: refusals.map(([fnPath, , code]) => ({ fnPath, code })), stateUnchanged: true,
      commandsExercised: ["supplierCostRecoveries.reverseReceipt", "expenses.reverseExpense", "vehicles.correctAcquisitionCost"] };
  });
  await runOpeningRehearsalCases(ctx);
  // U-RET is NOT run here: it must run after the cleanup cases. See `runRehearsalSequence` in accountingPreviewRehearsal.mjs.

  // ── P1 — a CLOSED period holds the posting; it does not half-post it ───────
  //
  // RUNS LAST, AND THAT IS STRUCTURAL. Closing the organization's only open
  // period changes the world for every case after it: postings would be held
  // for a reason those cases do not know about, and they would go red while the
  // product behaved correctly. A case whose side effects invalidate its
  // neighbours has to be the last thing that happens.
  //
  // The property under test is the one the posting engine documents: no open
  // period is a TEMPORARY HOLD. The money decision is recorded, the event waits
  // in the outbox, and the general ledger is not touched — not touched
  // *partially* least of all, which is the outcome that would leave a
  // dealership's accounts internally inconsistent with no error anywhere.
  await recordCase(
    results,
    "P1",
    "with no OPEN period the posting is HELD in the outbox and the GL is not partially written",
    async () => {
      const periods = await ownerMust("query", "accountingPeriods:list", { orgId });
      const open = (periods ?? []).filter((p) => p.status === "OPEN");
      if (open.length === 0) {
        unproven("no OPEN period existed to close, so the closed-period behaviour was never exercised");
      }

      // The fixture is built while the period is still OPEN, on purpose: taking
      // a deposit and allocating it are ordinary trading and they post normally.
      const fx = await makePartiallyCommittedDeposit({ orgId, ownerMust, label: "p1" });

      // SUP-MARGIN posts a consignment margin and two collections to 1240.
      // Those are outside the cost-recovery subledger, even once fully paid.
      // Acknowledge only that truthful warning; a changed fixture or any new
      // warning must leave P1 UNPROVEN, never silently widen this allowance.
      const checklist = await ownerCall("query", "accountingPeriods:closeChecklist", {
        orgId,
        periodId: open[0]._id,
      });
      if (!checklist.ok) {
        unproven("the close checklist could not be read through the supported query");
      }
      const expectedWarnings = [SUPPLIER_RECOVERABLES_RECON_FAMILY_WARNING];
      const warnings = checklist.value?.warnings;
      if (!Array.isArray(warnings) || warnings.length !== expectedWarnings.length ||
          !expectedWarnings.every((warning) => warnings.includes(warning))) {
        unproven(`the close checklist warnings differ from the expected supplier-margin warning: ${JSON.stringify(warnings)}`);
      }

      // Close through the real mutation. If the product refuses — a close
      // checklist that is not clean is a legitimate refusal, not a defect —
      // this case reports UNPROVEN rather than inventing a way through. Forcing
      // the period shut by another route would be exactly the "manual state
      // forcing that bypasses the behaviour under test" the floor prohibits.
      const closed = await ownerCall("mutation", "accountingPeriods:close", {
        orgId,
        periodId: open[0]._id,
        acknowledgedWarnings: expectedWarnings,
      });
      if (!closed.ok) {
        unproven(`the period could not be closed through the supported mutation: ${closed.error.slice(0, 200)}`);
      }

      // ⚠️ THE BASELINE IS TAKEN HERE, AFTER THE CLOSE — and the first cloud run
      // of this case failed because it was taken before the fixture instead.
      // Creating the deposit and allocating it posted three journal entries
      // while the period was still open, and those landed inside the measured
      // window, so the case reported "3 journals written while no period is
      // OPEN" about entries the product was entirely right to write.
      //
      // That is a false accusation of a financial defect, which is worse than a
      // missed one: it burns a real investigation and, repeated, it teaches
      // everyone to discount the case. The window has to contain the release
      // and nothing else.
      const beforeEntries = await allJournalEntries({ orgId, ownerMust });

      const release = await resolverCall("mutation", "deposits:release", {
        orgId,
        depositId: fx.depositId,
        resolution: "REFUNDED",
        refundMethod: "CASH",
        idempotencyKey: `release-deposit:${fx.depositId}:REFUNDED:CASH:gen0`,
      });

      const afterEntries = await allJournalEntries({ orgId, ownerMust });
      const pending = await ownerMust("query", "accountingOutbox:listPending", {
        orgId,
        status: "PENDING",
        limit: 200,
      });
      const failed = await ownerMust("query", "accountingOutbox:listPending", {
        orgId,
        status: "FAILED",
        limit: 200,
      });

      // Whichever disposition the product chose — refuse the command outright,
      // or accept it and hold the posting — the GL must be untouched. A NEW
      // journal entry written while no period is open is the partial-post
      // outcome this case exists to rule out.
      expectEqual(
        (afterEntries ?? []).length,
        (beforeEntries ?? []).length,
        "journal entries written while no accounting period is OPEN"
      );
      if ((failed ?? []).length > 0) {
        fail(
          `a posting DEAD-LETTERED rather than being held while the period was closed: ` +
            `${JSON.stringify(failed.slice(0, 2)).slice(0, 300)}`
        );
      }
      if (release.ok && (pending ?? []).length === 0) {
        fail(
          "the release was accepted, no journal was written, and nothing is waiting in the outbox — " +
            "the money decision exists on the deposit row with no path to the books at all"
        );
      }

      const row = await readDeposit({ orgId, vehicleId: fx.vehicleA, depositId: fx.depositId, ownerMust });
      return {
        closedPeriodId: String(open[0]._id),
        releaseAccepted: release.ok,
        releaseRefusal: release.ok ? null : release.error.slice(0, 200),
        journalEntriesBefore: (beforeEntries ?? []).length,
        journalEntriesAfter: (afterEntries ?? []).length,
        pendingOutboxEvents: (pending ?? []).length,
        failedOutboxEvents: (failed ?? []).length,
        depositRow: { released: row.releasedAmountMinor ?? 0, releaseCount: row.releaseCount ?? 0 },
      };
    }
  );
}

/**
 * Every remaining retained position for a customer, paged to exhaustion.
 *
 * `collections:listRetainedCredits` documents that `onlyRemaining` filters the
 * PAGE rather than the query, so `page.length < numItems` -- including zero --
 * is not the end of the results. Stopping at the first page would let this
 * rehearsal report a customer's money as missing because it sat on page two.
 */
async function readRetainedCredits({ orgId, customerId, ownerMust }) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const result = await ownerMust("query", "collections:listRetainedCredits", {
      orgId,
      customerId,
      onlyRemaining: true,
      paginationOpts: { numItems: 50, cursor },
    });
    rows.push(...(result?.page ?? []));
    if (result?.isDone || !result?.continueCursor) break;
    cursor = result.continueCursor;
  }
  return rows;
}

/**
 * Proves that BOTH concurrent attempts actually reached the backend, in flight
 * together — before the final state is allowed to mean anything.
 *
 * Codex RG-01, reproduced: C1 and C2 recorded their `attempts` in the evidence
 * and asserted only the deposit's final state. One worker succeeding and one
 * crashing before it ever sent a request produces EXACTLY the expected result
 * — 2,000,000 released, releaseCount 1 — so a rehearsal that ran one request
 * would have certified concurrency it never measured. The certified run's own
 * artifact happened to show both workers healthy; the case could not have
 * told the difference.
 *
 * What is required, and why each part:
 *   - exactly the labelled attempts expected, each with exit code 0 and a
 *     parsed body: a worker that crashed or printed garbage is a TRANSPORT
 *     failure, and transport failure is UNPROVEN, never PASS and never FAIL —
 *     nothing about the product was measured;
 *   - HTTP 200 and a status of `success`, or an `error` whose message the
 *     CASE recognises as a product refusal: the product refusing the loser
 *     ("nothing left of this deposit") is a valid outcome of the race. Codex
 *     RG-01-R1, reproduced against the first fix: it accepted ANY error with
 *     a message, so a 503 with a non-JSON body, an auth refusal or an
 *     argument-validation error each certified an attempt that never reached
 *     `deposits.release` — the same false pass one layer down. An error the
 *     case does not recognise is UNPROVEN: nothing about the race was seen;
 *   - finite send/receive timestamps whose intervals OVERLAP: two requests
 *     that ran one after the other measure nothing about concurrency, however
 *     healthy each was. Overlap of client intervals is what this harness can
 *     honestly claim; it is not proof of overlap inside Convex transactions,
 *     and the evidence says so.
 */
export function assertBothAttemptsExecuted(attempts, expectedLabels, { productRefusals }) {
  const outcomes = {};
  const byLabel = new Map((attempts ?? []).map((a) => [a.label, a]));
  const transportFailures = [];
  for (const label of expectedLabels) {
    const a = byLabel.get(label);
    if (!a) {
      transportFailures.push(`${label}: no outcome recorded`);
      continue;
    }
    const r = a.result;
    if (a.exitCode !== 0 || !r || typeof r !== "object") {
      transportFailures.push(`${label}: exit ${a.exitCode}, ${r ? "unparseable result" : "no result"}`);
      continue;
    }
    if (r.status === "worker_error" || (r.status !== "success" && r.status !== "error")) {
      transportFailures.push(`${label}: worker status ${String(r.status)} — ${String(r.error ?? "").slice(0, 120)}`);
      continue;
    }
    if (r.httpStatus !== 200) {
      // Convex answers a handler's own refusal with 200 and status "error";
      // anything else never reached the handler — gateway, auth layer, a body
      // that was not JSON.
      transportFailures.push(`${label}: HTTP ${String(r.httpStatus)} — ${String(r.error ?? "").slice(0, 120)}`);
      continue;
    }
    if (r.status === "error") {
      const message = String(r.error ?? "");
      if (!productRefusals.some((re) => re.test(message))) {
        transportFailures.push(`${label}: error not recognised as a product refusal of this race — ${message.slice(0, 160)}`);
        continue;
      }
      outcomes[label] = "refused";
    } else {
      outcomes[label] = "success";
    }
    if (!Number.isFinite(r.sentAt) || !Number.isFinite(r.receivedAt) || r.receivedAt < r.sentAt) {
      transportFailures.push(`${label}: timestamps not finite/ordered (${r.sentAt} → ${r.receivedAt})`);
    }
  }
  if (transportFailures.length > 0) {
    unproven(
      `concurrency was NOT measured — ${transportFailures.join("; ")}. A worker that never reached the backend ` +
        `says nothing about the product; this is a harness failure, not a product result.`
    );
  }
  const [x, y] = expectedLabels.map((l) => byLabel.get(l).result);
  const overlap = x.sentAt <= y.receivedAt && y.sentAt <= x.receivedAt;
  if (!overlap) {
    unproven(
      `the two attempts did NOT overlap in flight (${x.sentAt}→${x.receivedAt} vs ${y.sentAt}→${y.receivedAt}); ` +
        `sequential requests measure nothing about concurrency`
    );
  }
  return {
    bothExecuted: true,
    intervalsOverlap: true,
    outcomes,
    overlapNote: "client send/receive intervals overlap; not proof of overlap inside Convex transactions",
  };
}

/**
 * The one refusal a healthy `deposits.release` race can produce: the loser
 * finds nothing free. Pinned by the same pattern the product's own tests use
 * (`convex/multiVehicleDepositAllocation.test.ts`); the product throws a plain
 * ConvexError string here, so there is no code to pin instead.
 */
const NOTHING_LEFT_REFUSAL = /nothing left of this deposit/i;

/** Keeps the validator's own shape out of the evidence without hiding its verdict. */
function summarizeValidation(report) {
  if (!report || typeof report !== "object") return null;
  return {
    missing: report.missing ?? [],
    ...(typeof report.valid === "boolean" ? { valid: report.valid } : {}),
  };
}

/**
 * Every collection payment for the org, through the paginated public query.
 *
 * Paginated on purpose rather than with a large page size: the page cap is the
 * product's, and a rehearsal that assumed one page would silently stop
 * reconciling as soon as the fixture count grew past it.
 */
async function listCollectionPayments({ orgId, ownerMust }) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const result = await ownerMust("query", "collections:listPayments", {
      orgId,
      paginationOpts: { numItems: 100, cursor },
    });
    if (!Array.isArray(result?.page)) unproven("collection payment listing has no page");
    rows.push(...result.page);
    if (result.isDone) return rows;
    if (!result.continueCursor || result.continueCursor === cursor) {
      unproven("collection payment listing has no advancing cursor");
    }
    cursor = result.continueCursor;
  }
  unproven("collection payment listing exceeds the rehearsal page cap");
}

/* ────────────────────────────────────────────────────────────────────────────
 * LEDGER RECONCILIATION HELPERS — the owner-proxy's evidence-floor closure
 * (2026-09-11 09:51). Every one of these reads the product the way its
 * consumer would, binds a money claim to the JOURNAL LINES that carry it, and
 * takes its expectations from somewhere other than the figure being judged.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * The product's supported denominations, MIRRORED from `convex/utils/money.ts`
 * (`CURRENCY_SCALES`). The rehearsal cannot import that TypeScript module from
 * plain Node on the CI runner, so it carries a copy — and
 * `accountingRehearsalCases.test.ts` reads the product source and fails if the
 * two ever disagree, so this is a pinned mirror rather than a second opinion.
 *
 * Why it exists at all: RC1 used to derive the minor-unit scale from the amount
 * it was about to judge (`scale = remaining / 500`, then `remaining == 500 *
 * scale`), which is circular — the owner-proxy read it and said so. The
 * denomination now comes from the organization's own currency and this table,
 * and the amount under test has no say in it.
 */
export const CURRENCY_SCALES = {
  JOD: 3,
  KWD: 3,
  BHD: 3,
  OMR: 3,
  USD: 2,
  EUR: 2,
  GBP: 2,
  SAR: 2,
  AED: 2,
  QAR: 2,
  EGP: 2,
  JPY: 0,
};

/**
 * The product's own default when an organization has never set a currency —
 * `getOrgCurrency` in `convex/accounting/workflowHooks.ts` returns
 * `settings?.currency ?? "JOD"`. Mirrored and pinned by the same test as the
 * scale table. The first cloud run of this closure failed all four money cases
 * on "the organization carries no currency": the runner read the
 * `organizations` row, which has no such field, while the product resolves
 * the denomination from `orgSettings` with this default. The org/currency
 * contract is the product's resolver, not a field I assumed.
 */
export const DEFAULT_ORG_CURRENCY = "JOD";

/**
 * AF-318-01 — `accountingLedger:listJournalEntries` now takes real cursor
 * pagination (`paginationOpts`) instead of a fixed `limit`, so a rehearsal
 * case asking "every journal entry for this org" has to walk every page the
 * same way the General Ledger UI does, not assume one bounded call already
 * saw everything. Bounded to 200 pages (20,000 entries at the default page
 * size) so a genuinely runaway org fails loudly instead of looping forever.
 */
async function allJournalEntries({ orgId, ownerMust, periodId, accountId }) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const result = await ownerMust("query", "accountingLedger:listJournalEntries", {
      orgId,
      ...(periodId ? { periodId } : {}),
      ...(accountId ? { accountId } : {}),
      paginationOpts: { numItems: 100, cursor },
    });
    if (!Array.isArray(result?.page)) unproven("journal entry listing has no page");
    rows.push(...result.page);
    if (result.isDone) return rows;
    if (!result.continueCursor || result.continueCursor === cursor) {
      unproven("journal entry listing has no advancing cursor");
    }
    cursor = result.continueCursor;
  }
  unproven("journal entry listing exceeds the rehearsal page cap");
}

/**
 * AF-318-01 — `accountingLedger:getAccountActivity` now paginates too; walk
 * every page to answer "every line this account has ever posted" the way a
 * rehearsal assertion needs, not just its first page.
 */
async function allAccountActivityLines({ orgId, ownerMust, accountId, fromDate, toDate }) {
  const lines = [];
  let cursor = null;
  let account = null;
  for (let page = 0; page < 200; page++) {
    const result = await ownerMust("query", "accountingLedger:getAccountActivity", {
      orgId,
      accountId,
      ...(fromDate !== undefined ? { fromDate } : {}),
      ...(toDate !== undefined ? { toDate } : {}),
      paginationOpts: { numItems: 100, cursor },
    });
    if (!result?.account) break;
    account = result.account;
    lines.push(...(result.lines ?? []));
    if (result.isDone || !result.continueCursor) break;
    cursor = result.continueCursor;
  }
  return { account, lines };
}

/** The organization's denomination, resolved the way the product resolves it. */
async function orgDenomination({ orgId, ownerMust }) {
  const settings = await ownerMust("query", "orgSettings:get", { orgId });
  const explicit = typeof settings?.currency === "string" && settings.currency.length > 0 ? settings.currency : null;
  const currency = explicit ?? DEFAULT_ORG_CURRENCY;
  const decimals = CURRENCY_SCALES[currency];
  if (decimals === undefined) {
    unproven(
      `the organization's currency ${currency} is not in the rehearsal's mirror of the product's supported ` +
        `denominations, so expected minor amounts cannot be derived independently`
    );
  }
  return { currency, decimals, minorPerMajor: 10 ** decimals, source: explicit ? "orgSettings.currency" : "product default" };
}

/** The literal JOD accounting month used by the owned CASH certification rows. */
async function ownedCashJodWindow({ caseId, orgId, ownerMust }) {
  const denom = await orgDenomination({ orgId, ownerMust });
  if (denom.currency !== "JOD" || denom.decimals !== 3) {
    unproven(`${caseId} requires the certified JOD denomination and three minor-unit decimals`);
  }
  const monthStart = new Date();
  const fromDate = Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), 1);
  const toDate = Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0, 23, 59, 59, 999);
  return { fromDate, toDate, reportArgs: { orgId, fromDate, toDate } };
}

/** Compare every consumer-visible account/currency balance, including accounts absent when zero. */
function expectSameAccountBalances(before, after, what, expectedDeltas = new Map()) {
  const balances = (report) => {
    if (!Array.isArray(report?.rows)) fail(`${what}: trial-balance rows are unavailable`);
    const byAccount = new Map();
    for (const row of report.rows) {
      if (!row.accountId || typeof row.currency !== "string" || !Number.isFinite(row.netMinor)) {
        fail(`${what}: trial-balance account, currency or net amount is unavailable`);
      }
      const key = JSON.stringify([String(row.accountId), row.currency]);
      if (byAccount.has(key)) fail(`${what}: duplicate account/currency row`);
      byAccount.set(key, row.netMinor);
    }
    return byAccount;
  };
  const beforeRows = balances(before);
  const afterRows = balances(after);
  for (const key of new Set([...beforeRows.keys(), ...afterRows.keys(), ...expectedDeltas.keys()])) {
    expectEqual(afterRows.get(key) ?? 0, (beforeRows.get(key) ?? 0) + (expectedDeltas.get(key) ?? 0),
      `${what}: ${key}`);
  }
}

/** A held CASH deposit changes only cash and the deposit liability across the whole chart. */
function expectHeldDepositAccountDeltas(before, after, keyOf, what) {
  const expectedDeltas = new Map();
  for (const [accountId, systemKey] of keyOf) {
    if (["CASH_ON_HAND", "CUSTOMER_DEPOSITS_LIABILITY"].includes(systemKey)) {
      expectedDeltas.set(JSON.stringify([accountId, "JOD"]), 200_000);
    }
  }
  if (expectedDeltas.size !== 2) unproven(`${what}: required chart accounts are unavailable`);
  expectSameAccountBalances(before, after, what, expectedDeltas);
}

/** Bind both reads of the original cash receipt to the same literal identity. */
function expectC3IncomingPayment(payment, { orgId, customerId, depositId, paymentId }) {
  for (const [field, expected] of [
    ["_id", String(paymentId)], ["orgId", String(orgId)], ["direction", "IN"],
    ["payerType", "CUSTOMER"], ["customerId", String(customerId)],
    ["method", "CASH"], ["amountMinor", 200_000], ["currency", "JOD"],
    ["scale", 3], ["status", "SETTLED"],
    ["idempotencyKey", `deposit_received_${depositId}`],
    ["externalReference", `Deposit ${depositId}`],
  ]) {
    const actual = ["_id", "orgId", "customerId"].includes(field)
      ? String(payment?.[field]) : payment?.[field];
    expectEqual(actual, expected, `M486C3 incoming payment ${field}`);
  }
}

/** Deposit identity must still name the same customer, quote, car and payment after release. */
function expectC3DepositIdentity(deposit, phase, { orgId, quoteId, vehicleId, customerId,
  depositId, paymentId }) {
  for (const [field, expected] of [
    ["_id", String(depositId)], ["orgId", String(orgId)],
    ["quoteId", String(quoteId)], ["vehicleId", String(vehicleId)],
    ["customerId", String(customerId)], ["amount", 200], ["amountMinor", 200_000],
    ["currency", "JOD"], ["method", "CASH"],
    ["canonicalPaymentId", String(paymentId)],
  ]) {
    const actual = ["_id", "orgId", "quoteId", "vehicleId", "customerId",
      "canonicalPaymentId"].includes(field) ? String(deposit?.[field]) : deposit?.[field];
    const label = {
      canonicalPaymentId: "canonical payment identity",
      customerId: "customer identity",
    }[field] ?? field;
    expectEqual(actual, expected, `M486C3 ${phase} deposit ${label}`);
  }
}

/** The event carries the economic facts that the posting rule consumed. */
function expectC3DepositEventPayload(event, phase, { depositId, customerId }) {
  for (const [field, expected] of [
    ["depositId", String(depositId)], ["amountMinor", 200_000],
    ["currency", "JOD"], ["customerId", String(customerId)],
    ["paymentMethod", "CASH"],
  ]) {
    const actual = ["depositId", "customerId"].includes(field)
      ? String(event?.payload?.[field]) : event?.payload?.[field];
    expectEqual(actual, expected, `M486C3 ${phase} event payload ${field}`);
  }
}

/** Select new collection rows by identity first, then validate their economic fields. */
function expectC3CollectionPaymentCensus(before, after) {
  const ids = (rows) => {
    const values = rows.map((row) => String(row?._id ?? ""));
    if (values.some((id) => !id) || new Set(values).size !== values.length) {
      unproven("M486C3 collection payment census has missing or duplicate ids");
    }
    return new Set(values);
  };
  const original = ids(before);
  const final = ids(after);
  const originalRows = new Map(before.map((row) => [String(row._id), row]));
  const stableRow = (row) => JSON.stringify(Object.keys(row)
    .sort((a, b) => a.localeCompare(b)).map((key) => [key, row[key]]));
  for (const id of original) {
    if (!final.has(id)) fail("M486C3 collection payment census lost an existing row");
    const current = after.find((row) => String(row._id) === id);
    expectEqual(stableRow(current), stableRow(originalRows.get(id)),
      "M486C3 existing collection payment changed");
  }
  const added = after.filter((row) => !original.has(String(row._id)));
  expectEqual(added.length, 2, "M486C3 collection payment census adds exactly two rows");
  const incoming = added.filter((row) => row.direction === "IN");
  const outgoing = added.filter((row) => row.direction === "OUT");
  expectEqual(incoming.length, 1, "M486C3 collection payment census has one incoming row");
  expectEqual(outgoing.length, 1, "M486C3 collection payment census has one outbound row");
  return { inbound: incoming[0], outbound: outgoing[0] };
}

/** Compare the public operational P&L, which is sourced from transactions rather than the GL. */
function expectSameOperationalProfit(before, after, what) {
  for (const field of ["totalRevenue", "costOfGoodsSold", "grossProfit",
    "operatingExpenses", "netProfit", "grossTransactionValue"]) {
    if (![before?.[field], after?.[field]].every(Number.isFinite)) {
      unproven(`${what}: operational profit report ${field} is unavailable`);
    }
    expectEqual(after[field], before[field], `${what}: operational profit report ${field}`);
  }
}

/** Require only the two named refund-cycle postings in the org-wide journal census. */
function expectOnlyJournalEntriesAdded(before, after, expectedIds, what) {
  const ids = (entries) => {
    const values = entries.map((entry) => String(entry?._id ?? ""));
    if (values.some((id) => !id) || new Set(values).size !== values.length) {
      unproven(`${what}: journal census has missing or duplicate ids`);
    }
    return new Set(values);
  };
  const original = ids(before);
  const final = ids(after);
  for (const id of original) {
    if (!final.has(id)) fail(`${what}: an existing journal entry disappeared`);
  }
  const added = [...final].filter((id) => !original.has(id));
  const expected = expectedIds.map(String);
  if (new Set(expected).size !== expected.length) {
    unproven(`${what}: expected journal ids contain a duplicate`);
  }
  expectEqual(added.length, expected.length, `${what}: added journal entry count`);
  for (const id of expected) {
    if (!added.includes(id)) fail(`${what}: expected journal entry was not added`);
  }
}

/** account id → system key, and system key → account id, from the org's real chart. */
async function chartIndex({ orgId, ownerMust }) {
  const chart = await ownerMust("query", "chartOfAccounts:list", { orgId });
  const keyOf = new Map();
  const accountOf = new Map();
  for (const a of chart ?? []) {
    keyOf.set(String(a._id), a.systemKey ?? a.code ?? "?");
    if (a.systemKey && !accountOf.has(a.systemKey)) accountOf.set(a.systemKey, a._id);
  }
  return { keyOf, accountOf };
}

/**
 * The ONE accounting event for a source and type, and the journal entry it
 * points at. "One economic occurrence" is asserted here, on the event, because
 * a duplicate event is the shape every row-level check is blind to.
 */
async function eventAndJournal({ orgId, ownerMust, sourceType, sourceId, eventType, expectStatus = "POSTED", pick }) {
  // `pick` selects by payload when the source id is a composed string the
  // product formats internally (a receipt application); otherwise the event is
  // addressed by its source, the way the ledger indexes it.
  const events = await ownerMust(
    "query",
    "accountingLedger:listAccountingEvents",
    pick ? { orgId, limit: 200 } : { orgId, sourceType, sourceId: String(sourceId), limit: 200 }
  );
  const matching = (events ?? []).filter((e) => e.eventType === eventType && (!pick || pick(e)));
  expectEqual(matching.length, 1, `${eventType} events for ${sourceType} ${sourceId} (one economic occurrence)`);
  const event = matching[0];
  if (pick) sourceId = event.sourceId;
  expectEqual(event.status, expectStatus, `status of the ${eventType} event for ${sourceType} ${sourceId}`);
  if (!event.journalEntryId) {
    fail(`the ${eventType} event for ${sourceType} ${sourceId} points at NO journal entry — the books were not reached`);
  }
  const detail = await ownerMust("query", "accountingLedger:getJournalEntry", {
    orgId,
    journalEntryId: event.journalEntryId,
  });
  if (!detail?.entry) fail(`journal entry ${event.journalEntryId} for ${eventType} could not be read back`);
  // The binding runs BOTH ways: the entry must name the same source the event
  // does, and the same event. An entry found through an id is not evidence
  // until it says, itself, what it is for.
  expectEqual(String(detail.entry.accountingEventId), String(event._id), "the journal entry's accountingEventId");
  expectEqual(detail.entry.sourceType, sourceType, "the journal entry's sourceType");
  expectEqual(String(detail.entry.sourceId), String(sourceId), "the journal entry's sourceId");
  return { event, entry: detail.entry, lines: detail.lines ?? [] };
}

/**
 * Exact lines: the multiset of (system key, debit, credit) must equal the
 * expectation — no missing line, no extra line, no amount off by a minor unit
 * — and every line must be denominated in the organization's currency at its
 * scale. A balanced entry on the wrong accounts, or the right accounts in the
 * wrong denomination, fails here; per-entry balance (B2) cannot see either.
 */
function expectExactLines(lines, keyOf, expected, { currency, decimals, what, customerId }) {
  const shape = (key, debit, credit) => `${key} Dr ${debit} Cr ${credit}`;
  const actual = lines.map((l) => shape(keyOf.get(String(l.accountId)) ?? "?", l.debitMinor ?? 0, l.creditMinor ?? 0)).sort((a, b) => a.localeCompare(b));
  const wanted = expected.map((e) => shape(e.key, e.debitMinor ?? 0, e.creditMinor ?? 0)).sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    fail(`${what}: journal lines are not exactly the expected posting.\n  expected ${JSON.stringify(wanted)}\n  actual   ${JSON.stringify(actual)}`);
  }
  for (const l of lines) {
    expectEqual(l.currency, currency, `${what}: currency on a journal line`);
    expectEqual(l.scale, decimals, `${what}: minor-unit scale on a journal line`);
    if (customerId !== undefined) {
      expectEqual(String(l.customerId), String(customerId), `${what}: customer dimension on a journal line`);
    }
  }
}

/** A customer's net position on one control account, from the GL itself. */
async function customerNetOnAccount({ orgId, ownerMust, accountId, customerId }) {
  const activity = await allAccountActivityLines({ orgId, ownerMust, accountId });
  if (!activity?.account) fail(`account ${accountId} could not be read back for its activity`);
  const mine = (activity.lines ?? []).filter((l) => String(l.customerId) === String(customerId));
  const debit = mine.reduce((s, l) => s + (l.debitMinor ?? 0), 0);
  const credit = mine.reduce((s, l) => s + (l.creditMinor ?? 0), 0);
  return { debit, credit, lines: mine.length, normalBalance: activity.account.normalBalance };
}

/**
 * Every receivable carrying a run-stamped title. Sonnet MAX R4-A1: RT2 checked
 * its receivable footprints by the id the replay RETURNED — so a replay that
 * hands back the original id while minting a second row under a fresh id
 * passed. The other six steps already scope by a run property; these do now.
 */
async function receivablesTitled({ orgId, ownerMust, title, planLabel }) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const result = await ownerMust("query", "collections:listReceivables", {
      orgId,
      paginationOpts: { numItems: 100, cursor },
    });
    rows.push(
      ...(result?.page ?? []).filter((r) => (planLabel ? r.paymentPlanLabel === planLabel : r.title === title))
    );
    if (result?.isDone || !result?.continueCursor) break;
    cursor = result.continueCursor;
  }
  return rows;
}

/** Pages the receivable list to find ONE receivable by id. */
async function findReceivable({ orgId, ownerMust, receivableId }) {
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const result = await ownerMust("query", "collections:listReceivables", {
      orgId,
      paginationOpts: { numItems: 100, cursor },
    });
    const hit = (result?.page ?? []).find((r) => String(r._id) === String(receivableId));
    if (hit) return hit;
    if (result?.isDone || !result?.continueCursor) break;
    cursor = result.continueCursor;
  }
  fail(`receivable ${receivableId} is not listed at all`);
}

/** A fresh STOCK vehicle for cases that need a car nobody else is committed to. */
async function makeVehicle({ orgId, ownerMust, label }) {
  const stamp = Date.now().toString(36);
  const vin = `RHS${label}${stamp}`.replace(/[ioq]/gi, "z").toUpperCase().padEnd(17, "0").slice(0, 17);
  return createVehicleForRehearsal(ownerMust, {
    orgId,
    vin,
    make: "Toyota",
    model: `Camry-${label}`,
    year: 2022,
    mileage: 800,
    color: "Blue",
    fuelType: "Gasoline",
    transmission: "Automatic",
    sellingPrice: 22000,
    sourceType: "STOCK",
    status: "AVAILABLE",
    purchasePrice: 15000,
    purchasePaymentMethod: "CASH",
    idempotencyKey: `rehearsal-${label}-vehicle-${stamp}-${uuid()}`,
  });
}

/**
 * The retry contract, asserted the same way for every command: the replay is
 * ACCEPTED (a refused retry leaves the operator retrying with fresh content)
 * and returns the ORIGINAL identity (a fresh one is the double-spend).
 */
async function replayMustReturnSame({ call, must, fnPath, args, what }) {
  const first = await must("mutation", fnPath, args);
  const replay = await call("mutation", fnPath, args);
  if (!replay.ok) {
    fail(`replaying ${what} with the SAME identity was refused (${String(replay.error).slice(0, 200)}) — a refused retry is not a safe retry`);
  }
  const norm = (v) => JSON.stringify(Array.isArray(v) ? v.map(String).sort((a, b) => a.localeCompare(b)) : String(v));
  if (norm(replay.value) !== norm(first)) {
    fail(`replaying ${what} returned a DIFFERENT identity (${norm(replay.value)} vs ${norm(first)}) — the retry acted twice`);
  }
  return first;
}
