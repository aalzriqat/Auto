import { confirmCashNoCosts } from "../test-utils/cashCloseoutFixture";
/**
 * SCRUM-195 PHASE 2 (M3) — ROOT-LOCAL FINALIZATION, SPECIFIED BEFORE IT EXISTS.
 *
 * ROUND 3. The round-2 specification at `53f62ebfc` was BLOCKED by both review
 * seats. This is a rebuild, not a patch: the defect was in what it left out, and
 * the omission was structural rather than incidental.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * WHY ROUND 2 WAS BLOCKED, IN ONE SENTENCE
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * IT SPECIFIED THE RELEASE SIDE FROM A SINGLE DOOR, AND THAT DOOR IS UNUSABLE
 * FOR THE COMMONEST CASE IN THE PRODUCT.
 *
 * `deposits.releaseVehicleAllocation` operates on a `depositVehicleHolds` row.
 * Those rows are written only when a quote carries more than one vehicle —
 * `deposits.ts:176`, "Only multi-vehicle deposits need a join row per vehicle",
 * guarded by `if (depositVehicleItems.length > 1)`. A walk-in who puts a deposit
 * on ONE car has no hold row at all, so that mutation throws
 * (`deposits.ts:1143`, "That vehicle holds no active share of this quote's
 * deposit."). G.7 below pins that fact so it can never be assumed away again.
 *
 * Built to the round-2 contracts, the natural M3 would have put the RELEASE
 * write in the only door under test. Every car released through
 * `deposits.release`, `deposits.voidDeposit`, `vehicles.releaseReservation`,
 * `applications.updateStatus(REJECTED)` or `applications.cancelApplication`
 * would have kept a permanently OPEN root — refused forever, with no recovery
 * API anywhere in the specified surface. That is SCRUM-199 exactly, recreated by
 * the specification written to eliminate it.
 *
 * The method error underneath it: round 1 was blocked for exercising one
 * COMPLETION door of four, and round 2 fixed that by enumerating the completion
 * doors from call sites. It then specified the RELEASE side with the first door
 * it happened to find, and never enumerated that side at all. A correction
 * applied to one half of a symmetric lifecycle is not a correction. Both halves
 * are enumerated from call sites here, and both enumerations are stated below.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * THE MODEL — B+, ROOT-ONLY FINALIZATION (owner rulings c15676, c15683)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * Phase 2 writes EXACTLY TWO OUTCOMES, both on `commitmentRoots`:
 *
 *      a sale completes for a committed car  ->  status OPEN -> CONSUMED
 *                                                consumedBySaleId = that sale
 *      the last live basis lets the car go   ->  status OPEN -> RELEASED
 *
 * Phase 2 NEVER writes `vehicleCommitmentClaims.status`, that table's
 * `consumedBySaleId`, or `restoredFromClaimId`. Claim lifecycle is Phase 3's
 * entirely. F.1, F.12 and F.13 assert the claim rows are left BYTE-IDENTICAL,
 * from three different directions.
 *
 * WHY NOT CONSUME THE CLAIMS (rejected option A): a root legitimately carries
 * several live episodes at once, so "consume the live claims" has no structural
 * cardinality bound, and "consume the right subset" has no defensible definition
 * when a root holds two deposit instalments plus a FINANCE episode. G.2, G.3 and
 * G.13 pin that cardinality fact first, in this file.
 *
 * WHY THE ROOT STILL NEEDS `consumedBySaleId`: without it Phase 3 would have to
 * GUESS which root a cancelled sale belonged to. It gives an exact sale -> root
 * entry point without pretending the individual episodes were consumed.
 *
 * ⚠️ `commitmentRoots.consumedBySaleId` DOES NOT EXIST IN THE SCHEMA YET, and
 * neither does a root-level `by_consumed_sale` index — today that index exists
 * only on `vehicleCommitmentClaims` (`schema.ts:3001`). This commit is
 * tests-only and cannot add either. The contracts read the field through one
 * narrow cast (`rootSaleStamp`) so the file typechecks against today's schema
 * while still specifying tomorrow's behaviour.
 *
 * `commitmentRoots.status` ALREADY admits OPEN | RELEASED | CONSUMED
 * (`schema.ts:2911`), and the table already carries `closedAt` / `closedReason`.
 * The terminal states are representable today; nothing has ever written one.
 * G.5 proves that.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * THE COMPLETION DOORS — ENUMERATED FROM CALL SITES
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * Walking upward from every call of `completeSale` / `completeSalesForLineItems`
 * / `completeExistingSale` gives exactly four public mutations:
 *
 *      sales.ts:372          ->  api.sales.create
 *      sales.ts:421          ->  api.sales.completeFromQuote
 *      sales.ts:523          ->  api.sales.completeDraft
 *      applications.ts:3130  ->  api.applications.finalizeDeal
 *
 * F.8a-F.8d exercise ALL FOUR, `finalizeDeal` included, through a real
 * financed lifecycle. F.9a-F.9e give each a negative ownership case — one test
 * per door, so an early failure cannot mask a later door.
 *
 * ⚠️ AND THE COMPLETION DOORS ARE NOT WIRED TO THE AUTHORITY YET. Phase 1 routes
 * only `deposits.create`, `applications.createFromQuote` and
 * `vehicles.createReservation` through `assertAcquirable` — `commitments.ts:958`
 * says so in terms: "Sale completion, trade-ins and inventory removal do NOT
 * come through here yet." F.3, F.4 and F.9a-F.9e verify that today a RIVAL's
 * `sales.completeFromQuote` on a held car SUCCEEDS.
 *
 * That refusal is Phase-2 scope, not a widening of it, because CONSUME is
 * otherwise undefined: if a rival may complete a sale on a car whose root
 * belongs to somebody else, then "the sale consumes the root" stamps the HELD
 * customer's root with the RIVAL's sale. The barrier that decides which root a
 * sale consumes is the same barrier that decides whether it may.
 *
 * ⚠️ ROUND 2 DECLARED THE FINANCED FIXTURE UNREACHABLE WITHOUT FAKING. That was
 * wrong. `registerHandover` (`test-utils/convexTest.ts:116`) is exported from
 * the module this file already imports, obtains the server-issued
 * `economicsStamp` by querying `applications.handoverStamp` exactly as a screen
 * does, and `financeLifecyclePhase1.test.ts:104` already drives the whole
 * financed lifecycle in seven lines with no `ctx.db` patching. Refusing to build
 * that fixture on the grounds that fixtures must reflect production, while the
 * same file fabricated 60 claim rows the real writer cannot produce, was not a
 * principle — it was an inconsistency. Both are fixed here: `financedSale()`
 * uses only product doors, and G.13/F.12 build their 61 episodes by real
 * repeated acquisition.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * THE RELEASE DOORS — ENUMERATED FROM CALL SITES
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * Walking outward from every writer of `holdActive: false` and every
 * status-terminalizing write on `vehicleReservations` / `financeApplications`
 * gives these public doors. Each one ends a commitment basis WITHOUT a sale:
 *
 *   D1  api.deposits.release (REFUNDED)          -> releaseHeldDeposit          single or multi
 *   D2  api.deposits.release (FORFEITED)         -> releaseHeldDeposit          single or multi
 *   D3  api.deposits.voidDeposit                 -> deposits.ts:327             single or multi
 *   D4  api.deposits.releaseVehicleAllocation    -> per-vehicle hold row        MULTI-VEHICLE ONLY
 *   D5  api.vehicles.releaseReservation          -> vehicles.ts:1825            reservation basis
 *   D6  api.applications.updateStatus(REJECTED)  -> releaseHoldForApplicationQuote
 *   D7  api.applications.cancelApplication       -> releaseHoldForApplicationQuote
 *
 * Plus two paths in the same class driven by the CLOCK rather than an operator,
 * and specified here too (F.28, F.29, F.30):
 *
 *   D8  internal.vehicles.expireReservations     -> vehicles.ts:1856   (cron sweep)
 *   D9  the inline expiry sweep inside api.vehicles.createReservation -> vehicles.ts:1596
 *
 * ⚠️ D8/D9 WERE ORIGINALLY DECLARED A GAP, AND THAT WAS WRONG. A review seat
 * showed the gap is a PERMANENT LOCK, not a deferral: `releaseReservation`
 * requires `status === "ACTIVE"` (vehicles.ts:1813), so once a reservation
 * EXPIRES there is no door left that can release its root — the car is refused
 * forever. Declaring a gap records that something is uncovered; it does not
 * make the uncovered thing safe.
 *
 * G.6a-G.6g run every one of D1-D7 and assert each creates ZERO sales, so no
 * contract below can be satisfied by a completion path wearing a release name.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * WHAT "ANOTHER LIVE BASIS" MEANS — owner ruling c15683
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * Releasing ONE piece of evidence does not automatically free the car, and it
 * does not silently kill another live workflow:
 *
 *      Remove the evidence that was explicitly released.
 *      Keep the root OPEN if another independent live basis still holds the car.
 *
 * So a refunded deposit on a car whose finance application is still APPROVED
 * leaves the money released, the application untouched, and the root OPEN — the
 * money operation succeeds without pretending the deal ended. F.23 and F.24.
 *
 * AND EXPLICIT VEHICLE RELEASE IS STRICTER. An operation whose actual meaning is
 * "take this car out of this deal" — `deposits.releaseVehicleAllocation` — must
 * REFUSE while a live FINANCE or RESERVATION basis still holds it. It does not
 * get to cancel a finance application because somebody clicked "remove vehicle";
 * the operator ends that workflow explicitly first. F.26.
 *
 * ⚠️⚠️ THE TRAP AN IMPLEMENTER WILL FALL INTO, STATED SO THEY DO NOT.
 *
 * `syncVehicleHoldStatus` (`utils/depositHelpers.ts:245`) already computes
 * something that LOOKS like this predicate:
 *
 *      hasHold = hasActiveDepositHold(...) || hasActiveReservationHold(...)
 *
 * IT IS A DIFFERENT QUESTION AND MUST NOT BE REUSED. It answers "should the
 * vehicle row read RESERVED", and FINANCE IS NOT IN IT — an application alone
 * never promotes a car to RESERVED. The canonical basis set under c15683 is
 * DEPOSIT | RESERVATION | FINANCE. Reusing `hasHold` would release a root while
 * an APPROVED finance application still held the car, which is the precise
 * outcome the ruling forbids. G.10 pins the divergence as ground truth.
 *
 * ⚠️ AND LIVENESS IS NOT A STATUS FIELD. The basis predicate must be derived
 * from the same conditions the product's own sweeps use:
 *
 *   DEPOSIT      live  <=>  deposit.holdActive === true && isDeleted !== true
 *                           (multi-vehicle: that vehicle's hold row still active)
 *   RESERVATION  live  <=>  status === "ACTIVE" AND expiresAt > now
 *                           — `expireReservations` (`vehicles.ts:1845`) is the
 *                           spec; an ACTIVE row past its expiry is NOT live, it
 *                           is merely unswept, and `.take(100)` means a backlog
 *                           can stretch that window well past the cron.
 *   FINANCE      live  <=>  status is in-flight — today's product answer is
 *                           `IN_FLIGHT_STATUSES` = DRAFT | PENDING_DOCS |
 *                           UNDER_REVIEW | APPROVED (`applications.ts:2050`).
 *
 * ⚠️ AND IT MUST NOT BE READ OFF THE CLAIM ROWS. Under B+ claims stay ACTIVE
 * forever, including on a CONSUMED root, so `claim.status === "ACTIVE"` is not
 * evidence that anything is still holding the car. F.12 makes this concrete: 61
 * ACTIVE episodes survive a completed sale untouched.
 *
 * ⚠️ WHICH FINANCE STATUSES HOLD A CAR IS ANSWERED ONCE, by the exported
 * `IN_FLIGHT_FINANCE_STATUSES`. It began as a local `const` inside
 * `createFromQuote`'s handler, and M3's first attempt ADDED the shared constant
 * without deleting the local one — shipping the two independently-maintained
 * lists it claimed to have removed, which both reviewer seats caught. The local
 * copy is gone; acquisition and release now read the same array and cannot
 * drift. Same shape as the six acquisition writers that each decided evidence
 * kind for themselves.
 * G.9 pins the acquisition side of that set behaviourally; F.25 pins that the
 * release side agrees with it.
 *
 * Owner ruling on finance states: REJECTED and CANCELLED no longer hold the car.
 * That already matches the product — both call `releaseHoldForApplicationQuote`.
 * DRAFT is unreachable through `createFromQuote` (it writes PENDING_DOCS,
 * `applications.ts:2181`) but is retained in the set because the existing guard
 * retains it, and a DRAFT row from legacy data holding the car is the
 * conservative reading.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * PART A / PART B
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *   PART G (G.*) — what is TRUE TODAY AND STAYS TRUE. Green now, green after
 *   M3. If any of these is red, the model behind Part B is wrong and Part B is
 *   built on sand. In round 2 this caught three fixture errors before they
 *   could be misread as missing behaviour.
 *
 *   PART X held five contracts pinning the gap as it existed BEFORE M3 — a
 *   completed sale leaving the root OPEN, a release doing the same, a
 *   cancellation not freeing the car, a committed car being soft-deletable, and
 *   an expired reservation locking the car forever. M3 makes all five false, so
 *   the M3 commit DELETED them. They are named here rather than kept, because a
 *   contract asserting behaviour the system no longer has is not evidence.
 *
 *   PART B (F.*) — what M3 must do. Red now, each failing at its OWN
 *   finalization assertion and never in setup.
 *
 *   ⚠️ WHICH CONTRACTS DO NOT SURVIVE M3 IS ANSWERED IN ONE PLACE ONLY: the
 *   PART X block header, further down. It lists them, names the Part-B contract
 *   that falsifies each, and states the rule for what belongs there.
 *
 *   Deliberately not restated here. An earlier revision described the set in
 *   both places, the set grew from two to five, and only one copy was updated —
 *   so the file contradicted itself for two review rounds. A count kept in two
 *   places is a count that will disagree with itself.
 *
 * No contract imports a finalization function. Importing something unwritten is
 * a compile error that would turn the whole file red, PARTS G and X included,
 * destroy the only signal the split provides. Every contract asserts observable
 * state after a real product door has run.
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * FIXTURE DISCIPLINE
 * ══════════════════════════════════════════════════════════════════════════════
 *
 * `ctx.db` seeds org / user / role / customer / vehicle scaffolding and is used
 * for READS. Every ACT under test goes through a real product mutation under a
 * real authenticated identity.
 *
 * ⚠️ ONE NARROW EXCEPTION, AND IT IS THE ONLY ONE: F.28/F.29/F.30 and the
 * retired G.12c patch `vehicleReservations.expiresAt` into the past on a row a
 * REAL door created. That simulates the CLOCK, not the state —
 * `createReservation` refuses a past expiry (vehicles.ts:1556), so an expired
 * reservation cannot be produced any other way without literally waiting, and
 * both sweeps compare the stored `expiresAt` against `Date.now()` with no
 * notion of how it got there. This is categorically unlike fabricating a row in
 * a shape no writer produces, which is what an earlier round was blocked for. There is no write-capable backdoor into quotes,
 * deposits, reservations, applications, sales or the commitment authority, and
 * no test mutation exists to provide one.
 *
 * TWO REAL IDENTITIES, because three separation-of-duties controls sit directly
 * across these paths and each one killed a contract IN SETUP in an earlier
 * round:
 *
 *   - `sales.ts:641` assertDifferentActors — a seller may not cancel their own sale
 *   - `depositHelpers.ts:946` — a deposit's creator may not refund or forfeit it
 *   - `applications.ts:2307` — a salesperson may not approve their own application
 */

import { describe, expect, test, vi } from "vitest";
import { convexTestWithComponents, registerHandover } from "../test-utils/convexTest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import {
  COMMITMENT_MESSAGES,
  consumeRootForSale,
  releaseRootIfNoLiveBasis,
} from "./commitments";

// SCRUM-802 legacy-cash-lifecycle opt-out: this suite uses a cash completion only as a FIXTURE (it completes a cash sale, then collects or
// cancels it, to test something else), so it runs with the SCRUM-802 pilot containment off. The containment
// itself is pinned with the real switch by convex/scrum802CashSaleContainment.test.ts, and the certification
// files run with it on. The census in convex/scrum802OptOutCensus.test.ts allows only the files listed there.
vi.mock("./utils/saleDebtContainment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/saleDebtContainment")>()),
  CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED: false,
}));

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const PERMISSIONS = [
  "create:sales",
  "edit:sales",
  "view:sales",
  "delete:sales",
  "edit:vehicles",
  "view:vehicles",
  "delete:vehicles",
  "approve:requests",
  "manage:finance",
  "view:finance",
  "view:finance_applications",
  "create:finance_application",
  "review:finance_application",
  "approve:finance_application",
  "finalize:financed_deal",
  "confirm:finance_disbursement",
  "verify:finance_documents",
  "register:vehicle_handover",
  "register:expected_payment",
];

const PRICE = 30_000;

/**
 * `commitmentRoots.consumedBySaleId` is Phase-2 implementation work and is not
 * in the schema yet. Reading it through this cast lets a tests-only commit
 * specify the behaviour without the file failing to typecheck today.
 */
function rootSaleStamp(root: Doc<"commitmentRoots">): string | undefined {
  const stamped = (root as unknown as { consumedBySaleId?: Id<"sales"> }).consumedBySaleId;
  return stamped === undefined ? undefined : String(stamped);
}

// ── fixtures ────────────────────────────────────────────────────────────────

async function seedDealer(suffix: string) {
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
  const orgId = await t.run((ctx) =>
    ctx.db.insert("organizations", { name: `Dealer ${suffix}`, createdAt: Date.now() })
  );
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId,
      plan: "professional",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  const roleId = await t.run((ctx) =>
    ctx.db.insert("roles", { orgId, name: "Admin", permissions: PERMISSIONS })
  );

  const userId = await t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: `user_${suffix}`,
      email: `${suffix}@test.com`,
      name: "Sales User",
    })
  );
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
  const asUser = t.withIdentity({ subject: `user_${suffix}`, clerkId: `user_${suffix}` });

  // The SECOND identity. Same permissions — the controls below are about WHO
  // acted, not about what they are allowed to do, so a permission grant cannot
  // stand in for a second person.
  const managerId = await t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: `mgr_${suffix}`,
      email: `mgr-${suffix}@test.com`,
      name: "Manager",
    })
  );
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: managerId, roleId }));
  const asManager = t.withIdentity({ subject: `mgr_${suffix}`, clerkId: `mgr_${suffix}` });

  const customerA = await t.run((ctx) =>
    ctx.db.insert("customers", {
      orgId,
      firstName: "Customer",
      lastName: "A",
      phone: `+96279221${suffix.length}1`,
      createdAt: Date.now(),
    })
  );
  const customerB = await t.run((ctx) =>
    ctx.db.insert("customers", {
      orgId,
      firstName: "Customer",
      lastName: "B",
      phone: `+96279221${suffix.length}2`,
      createdAt: Date.now(),
    })
  );
  // SCRUM-455: a lender decides a finance application, so a REJECTED one needs a real financed quote (a company and an eligibility status).
  const companyId = await t.run((ctx) =>
    ctx.db.insert("financeCompanies", { orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0, isActive: true, defaultLtvPercent: 100, adminFees: 0 })
  );
  const statusId = await t.run((ctx) => ctx.db.insert("orgCustomerStatuses", { orgId, label: "Eligible", isActive: true, order: 1 }));
  return { t, orgId, userId, asUser, managerId, asManager, customerA, customerB, companyId, statusId };
}

type Seed = Awaited<ReturnType<typeof seedDealer>>;

let vinCounter = 0;
async function vehicle(seed: Seed) {
  vinCounter += 1;
  const vin = `3VWFA7AT${String(700000 + vinCounter).slice(0, 6)}ZZ`;
  return await seed.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: seed.orgId,
      vin,
      make: "Toyota",
      model: "RAV4",
      year: 2023,
      color: "White",
      fuelType: "Gasoline",
      transmission: "Automatic",
      mileage: 90,
      purchasePrice: 20_000,
      sellingPrice: PRICE,
      status: "AVAILABLE" as const,
      createdAt: Date.now(),
    })
  );
}

async function quoteFor(seed: Seed, customerId: Id<"customers">, vehicles: Array<Id<"vehicles">>) {
  return await seed.asUser.mutation(api.quotes.saveQuote, {
    orgId: seed.orgId,
    customerId,
    vehicleId: vehicles[0],
    vehicleItems: vehicles.map((vehicleId) => ({ vehicleId, unitPrice: PRICE })),
    mode: "CASH" as const,
    vehiclePrice: PRICE * vehicles.length,
    downPayment: 0,
    termMonths: 0,
  });
}

/** The same quote as `quoteFor`, financed through the seeded company (the public door), so its application is decided by a lender. */
async function financedQuoteFor(seed: Seed, customerId: Id<"customers">, vehicles: Array<Id<"vehicles">>) {
  return await seed.asUser.mutation(api.quotes.saveQuote, {
    orgId: seed.orgId,
    customerId,
    vehicleId: vehicles[0],
    mode: "CONFIGURED_FINANCE_COMPANY" as const,
    companyId: seed.companyId,
    customerEligibilityStatusIds: [seed.statusId],
    vehiclePrice: PRICE * vehicles.length,
    downPayment: 0,
    termMonths: 48,
    totalFinancedAmount: PRICE * vehicles.length,
  });
}

async function depositOn(seed: Seed, quoteId: Id<"quotes">, amount: number) {
  return await seed.asUser.mutation(api.deposits.create, { method: "CASH", idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    quoteId,
    amount,
  });
}

async function allocate(
  seed: Seed,
  quoteId: Id<"quotes">,
  allocations: Array<{ vehicleId: Id<"vehicles">; amount: number }>
) {
  return await seed.asUser.mutation(api.deposits.allocateToVehicles, {
    orgId: seed.orgId,
    quoteId,
    allocations,
  });
}

async function completeQuote(seed: Seed, quoteId: Id<"quotes">) {
  // Returns one sale id PER LINE ITEM, not a single id.
  return (await seed.asUser.mutation(api.sales.completeFromQuote, { idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    quoteId,
  })) as Array<Id<"sales">>;
}

/**
 * COMPLETION DOOR 1 — a direct completed sale, no quote wizard. Real: the UI
 * uses it. `quoteId` is carried so the sale is tied to the deal whose deposit
 * holds the car.
 */
async function directSale(
  seed: Seed,
  quoteId: Id<"quotes">,
  vehicleId: Id<"vehicles">,
  customerId: Id<"customers">
) {
  return (await seed.asUser.mutation(api.sales.create, { idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    vehicleId,
    customerId,
    salespersonId: seed.userId,
    salePrice: PRICE,
    saleDate: Date.now(),
    status: "COMPLETED" as const,
    quoteId,
  })) as Id<"sales">;
}

/**
 * COMPLETION DOOR 3, part one. `sales.createDraft` takes the sale's own fields
 * and, since SCRUM-425, never a quote: a quote becomes a sale only through its
 * own door. The draft is tied to the car and the customer, nothing else.
 */
async function createDraftFor(
  seed: Seed,
  vehicleId: Id<"vehicles">,
  customerId: Id<"customers">
) {
  return await seed.asUser.mutation(api.sales.createDraft, {
    orgId: seed.orgId,
    vehicleId,
    customerId,
    salespersonId: seed.userId,
    salePrice: PRICE,
    saleDate: Date.now(),
  });
}

/** The same door, for a single-car quote, with the cardinality asserted. */
async function completeQuoteOne(seed: Seed, quoteId: Id<"quotes">): Promise<Id<"sales">> {
  const ids = await completeQuote(seed, quoteId);
  expect(ids, "fixture: a one-car quote completes into exactly one sale").toHaveLength(1);
  return ids[0];
}

// ── the release doors, as callable product operations ───────────────────────

/** D1 / D2 — the whole deposit row is refunded or forfeited. */
async function releaseDeposit(
  seed: Seed,
  depositId: Id<"deposits">,
  resolution: "REFUNDED" | "FORFEITED"
) {
  // THROUGH THE MANAGER. `releaseHeldDeposit` calls `assertDifferentActors`
  // against `deposit.createdBy`, and the deposit was created by `asUser`.
  return await seed.asManager.mutation(api.deposits.release, { idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    depositId,
    resolution,
    ...(resolution === "REFUNDED" ? { refundMethod: "CASH" as const } : {}),
  });
}

/** D3 — the deposit was recorded in error. */
async function voidDeposit(seed: Seed, depositId: Id<"deposits">) {
  return await seed.asManager.mutation(api.deposits.voidDeposit, {
    orgId: seed.orgId,
    depositId,
    reason: "recorded against the wrong deal",
  });
}

/** D4 — this car leaves the deal. MULTI-VEHICLE QUOTES ONLY; see G.7. */
async function releaseVehicle(seed: Seed, quoteId: Id<"quotes">, vehicleId: Id<"vehicles">) {
  return await seed.asUser.mutation(api.deposits.releaseVehicleAllocation, {
    orgId: seed.orgId,
    quoteId,
    vehicleId,
    reason: "customer dropped this car from the deal",
  });
}

/** D5 — the reservation is given up. */
async function releaseReservation(seed: Seed, reservationId: Id<"vehicleReservations">) {
  return await seed.asUser.mutation(api.vehicles.releaseReservation, {
    orgId: seed.orgId,
    reservationId,
  });
}

/** D6 — the finance application is turned down. */
async function rejectApplication(seed: Seed, applicationId: Id<"financeApplications">) {
  return await seed.asManager.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "REJECTED" as const,
  });
}

/** D7 — the finance application is voided. */
async function cancelApplication(seed: Seed, applicationId: Id<"financeApplications">) {
  return await seed.asManager.mutation(api.applications.cancelApplication, { idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    applicationId,
    reason: "submitted against the wrong vehicle",
  });
}

// ── acquisition doors ───────────────────────────────────────────────────────

async function reserve(
  seed: Seed,
  vehicleId: Id<"vehicles">,
  customerId: Id<"customers">,
  extra: Record<string, unknown> = {}
) {
  await seed.asUser.mutation(api.vehicles.createReservation, {
      idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    vehicleId,
    customerId,
    // SCRUM-445: a deposit's method is asked, never defaulted.
    ...(extra.depositAmount !== undefined ? { depositMethod: "CASH" } : {}),
    ...extra,
  });
  // `createReservation` returns the vehicleId, not the reservation. Reading the
  // row back is a READ, not a write backdoor.
  const reservation = await seed.t.run(async (ctx) =>
    (await ctx.db.query("vehicleReservations").collect()).find(
      (r) => r.vehicleId === vehicleId && r.status === "ACTIVE"
    )
  );
  if (!reservation) throw new Error("fixture: createReservation left no ACTIVE reservation");
  return reservation._id;
}

/** An application driven to APPROVED through real doors, approved by the manager. */
async function approvedApplication(seed: Seed, quoteId: Id<"quotes">) {
  const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
    orgId: seed.orgId,
    quoteId,
  });
  await seed.asUser.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "UNDER_REVIEW" as const,
  });
  // A salesperson may not approve their own application (`applications.ts:2307`).
  await seed.asManager.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "APPROVED" as const,
  });
  return applicationId;
}

/**
 * COMPLETION DOOR 4 — the real financed close, product doors only.
 *
 * Modelled on `financeLifecyclePhase1.test.ts:104`, which drives exactly this
 * sequence. `registerHandover` fetches the server-issued economics stamp via
 * `applications.handoverStamp` rather than rebuilding it, so a test cannot pass
 * against a stamp the cockpit never actually projected.
 */
async function financedSale(seed: Seed, applicationId: Id<"financeApplications">) {
  await registerHandover(seed.asUser, api, seed.orgId, applicationId);
  await seed.asUser.mutation(api.applications.registerExpectedPayment, {
    orgId: seed.orgId,
    applicationId,
    method: "CASH" as const,
    expectedDate: Date.now() + 86_400_000,
  });
  await confirmCashNoCosts({ salesperson: seed.asUser, approver: seed.asManager, api, orgId: seed.orgId, applicationId });
  return (await seed.asUser.mutation(api.applications.finalizeDeal, { idempotencyKey: crypto.randomUUID(),
    orgId: seed.orgId,
    applicationId,
  })) as Id<"sales">;
}

/** Cancellation goes through the MANAGER — the seller may not cancel their own sale. */
async function cancelSale(seed: Seed, saleId: Id<"sales">) {
  return await seed.asManager.mutation(api.sales.update, {
    orgId: seed.orgId,
    saleId,
    status: "CANCELLED" as const,
  });
}

// ── observation ─────────────────────────────────────────────────────────────

/**
 * The audit facts EVERY terminal root must carry, whichever door closed it.
 *
 * Shared so a door cannot be added without them: asserting `closedAt` in some
 * contracts and not others let a door-specific implementation satisfy every
 * contract in this file while leaving the canonical table with no record of
 * when or why a deal ended.
 *
 * (Deliberately no total here. A count written into prose is a fact that goes
 * stale the next time a contract is added, and this file has now shipped four
 * separate stale counts across three review rounds. Say "every", not a number.)
 */
function expectTerminalRoot(
  root: Doc<"commitmentRoots">,
  expected: { status: "CONSUMED" | "RELEASED"; saleId?: string; door: string }
) {
  expect(root.status, `${expected.door}: terminal status`).toBe(expected.status);
  expect(rootSaleStamp(root), `${expected.door}: sale provenance`).toBe(expected.saleId);
  expect(root.closedAt, `${expected.door}: records WHEN the deal ended`).toBeTruthy();
  expect(root.closedReason, `${expected.door}: records WHY`).toBeTruthy();
}

async function rootsOn(seed: Seed, v: Id<"vehicles">) {
  return await seed.t.run(async (ctx) =>
    (await ctx.db.query("commitmentRoots").collect()).filter((r) => r.vehicleId === v)
  );
}

async function claimsOn(seed: Seed, v: Id<"vehicles">) {
  return await seed.t.run(async (ctx) =>
    (await ctx.db.query("vehicleCommitmentClaims").collect()).filter((c) => c.vehicleId === v)
  );
}

async function holdsOn(seed: Seed, v: Id<"vehicles">) {
  return await seed.t.run(async (ctx) =>
    (await ctx.db.query("depositVehicleHolds").collect()).filter((h) => h.vehicleId === v)
  );
}

async function salesCount(seed: Seed) {
  return await seed.t.run(async (ctx) => (await ctx.db.query("sales").collect()).length);
}

async function salesByVehicle(seed: Seed): Promise<Record<string, string>> {
  return await seed.t.run(async (ctx) => {
    const rows = await ctx.db.query("sales").collect();
    return Object.fromEntries(rows.map((s) => [String(s.vehicleId), String(s._id)]));
  });
}

/**
 * A FULL, ORDER-STABLE SNAPSHOT OF EVERY CLAIM DOCUMENT ON A VEHICLE.
 *
 * Round 2 compared a hand-picked subset of six fields, which is a census of what
 * I already suspected might change — it could not have detected a write to
 * `rootId`, `episodeSeq`, `applicationId`, `reservationId`, `quoteId` or
 * `resolvedReason`. Phase 2 is forbidden to write ANY claim field, so the
 * comparison is the whole document or it does not test the prohibition.
 */
async function claimSnapshot(seed: Seed, v: Id<"vehicles">): Promise<string> {
  const claims = await claimsOn(seed, v);
  return JSON.stringify(
    claims
      .map((c) => {
        const entries = Object.entries(c as Record<string, unknown>).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0
        );
        return Object.fromEntries(entries);
      })
      .sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1))
  );
}

/**
 * A SECOND DEALERSHIP IN THE SAME DATABASE, with its own user, customer and
 * car.
 *
 * `seedDealer` builds its own convex instance, so two calls of it cannot see
 * each other and a cross-tenant contract needs both tenants in ONE database.
 * Everything below is ordinary seed scaffolding — organization, subscription,
 * role, membership, customer, vehicle. No commitment state is fabricated here;
 * every root and claim in these contracts is opened by a real product writer
 * acting as a real authenticated identity.
 */
async function secondTenant(seed: Seed, suffix: string) {
  const orgId = await seed.t.run((ctx) =>
    ctx.db.insert("organizations", { name: `Other Dealer ${suffix}`, createdAt: Date.now() })
  );
  await seed.t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId,
      plan: "professional",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  const roleId = await seed.t.run((ctx) =>
    ctx.db.insert("roles", { orgId, name: "Admin", permissions: PERMISSIONS })
  );
  const userId = await seed.t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: `other_${suffix}`,
      email: `other-${suffix}@test.com`,
      name: "Other User",
    })
  );
  await seed.t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
  const customerId = await seed.t.run((ctx) =>
    ctx.db.insert("customers", {
      orgId,
      firstName: "Customer",
      lastName: "C",
      phone: `+9627900${String(vinCounter).padStart(5, "0")}`,
      createdAt: Date.now(),
    })
  );
  vinCounter += 1;
  const vehicleId = await seed.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId,
      vin: `2HGCM82633A${String(600000 + vinCounter).slice(0, 6)}`,
      make: "Mazda",
      model: "CX-5",
      year: 2023,
      color: "Blue",
      fuelType: "Gasoline",
      transmission: "Automatic",
      mileage: 100,
      purchasePrice: 20_000,
      sellingPrice: PRICE,
      status: "AVAILABLE" as const,
      createdAt: Date.now(),
    })
  );
  const asUser = seed.t.withIdentity({ subject: `other_${suffix}`, clerkId: `other_${suffix}` });
  return { orgId, userId, asUser, customerId, vehicleId };
}

/** Nothing at all was written for this vehicle. Used after every refusal. */
async function residueOn(seed: Seed, v: Id<"vehicles">) {
  return {
    roots: (await rootsOn(seed, v)).length,
    claims: (await claimsOn(seed, v)).length,
    sales: Object.prototype.hasOwnProperty.call(await salesByVehicle(seed), String(v)),
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// PART A — THE SYSTEM AS IT ACTUALLY IS
// ══════════════════════════════════════════════════════════════════════════════

describe("P2-G ground truth the M3 spec is built on", () => {
  test("G.1 a deposit opens exactly one OPEN root", async () => {
    const seed = await seedDealer("g1");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);

    const roots = await rootsOn(seed, v);
    expect(roots).toHaveLength(1);
    expect(roots[0].status, "a live deal holds the car").toBe("OPEN");
    expect(roots[0].customerId).toBe(seed.customerA);
  });

  test("G.2 ONE root carries SEVERAL live episodes — two instalments", async () => {
    const seed = await seedDealer("g2");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 3_000);
    await depositOn(seed, quoteId, 2_000);

    const roots = await rootsOn(seed, v);
    const claims = await claimsOn(seed, v);
    expect(roots, "one deal, one root").toHaveLength(1);
    expect(claims, "each instalment is its own episode").toHaveLength(2);
    expect(
      claims.filter((c) => c.status === "ACTIVE"),
      "AND BOTH ARE LIVE — this is what makes 'consume the live claims' undefinable"
    ).toHaveLength(2);
  });

  test("G.3 and it carries DIFFERENT EVIDENCE KINDS at once — DEPOSIT + FINANCE", async () => {
    const seed = await seedDealer("g3");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    await seed.asUser.mutation(api.applications.createFromQuote, { orgId: seed.orgId, quoteId });

    const claims = await claimsOn(seed, v);
    expect(await rootsOn(seed, v), "the application JOINS the deal already holding the car").toHaveLength(1);
    expect(new Set(claims.map((c) => c.evidenceKind))).toEqual(new Set(["DEPOSIT", "FINANCE"]));
    expect(claims.every((c) => c.status === "ACTIVE"), "both kinds live at once").toBe(true);
  });


  // ── D1-D7: every release door runs, and none of them is a sale ────────────
  test("G.6a D1 deposits.release REFUNDED runs on a SINGLE-car deal and creates no sale", async () => {
    const seed = await seedDealer("g6a");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);

    await releaseDeposit(seed, depositId, "REFUNDED");

    const deposit = await seed.t.run((ctx) => ctx.db.get(depositId));
    expect(deposit?.status).toBe("REFUNDED");
    expect(deposit?.holdActive, "the operational hold is gone").toBe(false);
    expect(await salesCount(seed), "a release is not a sale").toBe(0);
  });

  test("G.6b D2 deposits.release FORFEITED runs on a SINGLE-car deal and creates no sale", async () => {
    const seed = await seedDealer("g6b");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);

    await releaseDeposit(seed, depositId, "FORFEITED");

    const deposit = await seed.t.run((ctx) => ctx.db.get(depositId));
    expect(deposit?.status).toBe("FORFEITED");
    expect(deposit?.holdActive).toBe(false);
    expect(await salesCount(seed)).toBe(0);
  });

  test("G.6c D3 deposits.voidDeposit runs and creates no sale", async () => {
    const seed = await seedDealer("g6c");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);

    await voidDeposit(seed, depositId);

    const deposit = await seed.t.run((ctx) => ctx.db.get(depositId));
    expect(deposit?.status).toBe("VOIDED");
    expect(deposit?.holdActive).toBe(false);
    expect(await salesCount(seed)).toBe(0);
  });

  test("G.6d D5 vehicles.releaseReservation runs and creates no sale", async () => {
    const seed = await seedDealer("g6d");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA, { depositAmount: 1_000 });

    await releaseReservation(seed, reservationId);

    const reservation = await seed.t.run((ctx) => ctx.db.get(reservationId));
    expect(reservation?.status).toBe("RELEASED");
    expect(await salesCount(seed)).toBe(0);
  });

  test("G.6e D6 applications.updateStatus(REJECTED) runs and creates no sale", async () => {
    const seed = await seedDealer("g6e");
    const v = await vehicle(seed);
    const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });

    await rejectApplication(seed, applicationId);

    const app = await seed.t.run((ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe("REJECTED");
    expect(await salesCount(seed)).toBe(0);
  });

  test("G.6e-cash SCRUM-455: a CASH application cannot be rejected, keeps its root, and cancelling it releases the car", async () => {
    const seed = await seedDealer("g6ecash");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, { orgId: seed.orgId, quoteId });

    await expect(rejectApplication(seed, applicationId)).rejects.toThrow(/cash deal cannot be rejected/i);
    expect((await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status).toBe("PENDING_DOCS");
    expect((await rootsOn(seed, v))[0].status).toBe("OPEN");

    await cancelApplication(seed, applicationId);
    expect((await rootsOn(seed, v))[0].status).toBe("RELEASED");
  });
  test("G.6f D7 applications.cancelApplication runs and creates no sale", async () => {
    const seed = await seedDealer("g6f");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });

    await cancelApplication(seed, applicationId);

    const app = await seed.t.run((ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe("CANCELLED");
    expect(await salesCount(seed)).toBe(0);
  });

  test("G.6g D4 deposits.releaseVehicleAllocation runs on a MULTI-car deal and creates no sale", async () => {
    const seed = await seedDealer("g6g");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);

    await releaseVehicle(seed, quoteId, v1);

    const holds = await holdsOn(seed, v1);
    expect(holds.some((h) => h.allocationStatus === "RELEASED_AWAITING_DECISION")).toBe(true);
    expect(await salesCount(seed), "the money is undecided and no sale exists").toBe(0);
  });

  test("G.7 D4 IS STRUCTURALLY UNUSABLE ON A SINGLE-CAR DEPOSIT — the fact that broke round 2", async () => {
    const seed = await seedDealer("g7");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);

    expect(
      await holdsOn(seed, v),
      "deposits.ts:176 — only MULTI-vehicle deposits get a join row per vehicle"
    ).toHaveLength(0);

    await expect(
      releaseVehicle(seed, quoteId, v),
      "so the door round 2 built its whole release side on refuses the commonest walk-in case"
    ).rejects.toThrow(/holds no active share/i);
  });

  test("G.8 a REJECTED application also clears the quote's DEPOSIT holds", async () => {
    const seed = await seedDealer("g8");
    const v = await vehicle(seed);
    const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });
    expect(
      (await seed.t.run((ctx) => ctx.db.get(depositId)))?.holdActive,
      "precondition: the deposit is holding the car before the rejection"
    ).toBe(true);

    await rejectApplication(seed, applicationId);

    const deposit = await seed.t.run((ctx) => ctx.db.get(depositId));
    expect(
      deposit?.holdActive,
      "releaseHoldForApplicationQuote releases EVERY deposit hold on the quote, not only the finance basis"
    ).toBe(false);
    expect(deposit?.status, "but the MONEY is untouched and still needs a human decision").toBe("HELD");
  });

  // ⚠️ The refusals below are pinned to the finance guard's own message on
  // purpose. A bare `.rejects.toThrow()` here would also have been satisfied by
  // the COMMITMENT authority refusing the same call, which would have made this
  // contract silently test something other than what it names. Verified
  // empirically: `IN_FLIGHT_STATUSES` (applications.ts:2050) answers first.
  // ⚠️ DRAFT IS DELIBERATELY NOT EXERCISED, AND THE TITLE IS NARROWED TO SAY SO.
  //
  // `createFromQuote` writes PENDING_DOCS (applications.ts:2181), so DRAFT is
  // unreachable through every product door. Pinning it would need a fabricated
  // row, which is the fixture dishonesty this file refuses everywhere else.
  //
  // DRAFT's coverage is therefore STRUCTURAL, not behavioural: the header
  // requires M3 to hoist and REUSE `IN_FLIGHT_STATUSES` rather than restate it,
  // and DRAFT comes with it. If M3 restates the list instead, that requirement
  // is already violated and this omission is the least of it.
  test("G.9 the finance in-flight set blocks a rival application at every REACHABLE in-flight status", async () => {
    const seed = await seedDealer("g9");
    const v = await vehicle(seed);
    const q1 = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId: q1,
    });
    const q2 = await quoteFor(seed, seed.customerB, [v]);
    const rivalBlocked = () =>
      expect(
        seed.asUser.mutation(api.applications.createFromQuote, { orgId: seed.orgId, quoteId: q2 })
      ).rejects.toThrow(/already has an active finance application/i);

    await rivalBlocked(); // PENDING_DOCS

    await seed.asUser.mutation(api.applications.updateStatus, {
      orgId: seed.orgId,
      applicationId,
      status: "UNDER_REVIEW" as const,
    });
    await rivalBlocked(); // UNDER_REVIEW

    // APPROVED. Round 3 originally stopped before this, so the contract never
    // exercised the status that matters most to the release predicate.
    await seed.asManager.mutation(api.applications.updateStatus, {
      orgId: seed.orgId,
      applicationId,
      status: "APPROVED" as const,
    });
    await rivalBlocked(); // APPROVED
  });

  test("G.10 a finance application alone does NOT make the vehicle RESERVED", async () => {
    const seed = await seedDealer("g10");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await seed.asUser.mutation(api.applications.createFromQuote, { orgId: seed.orgId, quoteId });

    const vrow = await seed.t.run((ctx) => ctx.db.get(v));
    expect(
      vrow?.status,
      "syncVehicleHoldStatus computes hasHold from DEPOSIT|RESERVATION only — finance is not in it, " +
        "so M3 must NOT reuse it as the canonical basis predicate"
    ).toBe("AVAILABLE");
    expect(
      (await rootsOn(seed, v))[0]?.status,
      "while the CANONICAL root is OPEN — the two notions already diverge, and that is by design"
    ).toBe("OPEN");
  });

  test("G.11 a reservation opens a root carrying RESERVATION evidence", async () => {
    const seed = await seedDealer("g11");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA, { depositAmount: 1_000 });

    const roots = await rootsOn(seed, v);
    const claims = await claimsOn(seed, v);
    expect(roots).toHaveLength(1);
    expect(roots[0].status).toBe("OPEN");
    expect(roots[0].originReservationId, "the deal began life as a reservation").toBe(reservationId);
    expect(claims.map((c) => c.evidenceKind)).toEqual(["RESERVATION"]);
  });

  test("G.12 a cancelled sale leaves the canonical commitment history untouched", async () => {
    const seed = await seedDealer("g12");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const saleId = await completeQuoteOne(seed, quoteId);
    const before = await claimSnapshot(seed, v);

    await cancelSale(seed, saleId);

    expect(
      await claimSnapshot(seed, v),
      "cancellation is Phase 3's; today it performs zero canonical commitment work"
    ).toBe(before);
  });

  test("G.13 a root carries 60+ live episodes built by REAL production acquisitions", async () => {
    const seed = await seedDealer("g13");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    // Real instalments through the real door. Round 2 fabricated these rows with
    // ctx.db and got the shape wrong: `CommitmentEvidence` REQUIRES `depositId`
    // for kind DEPOSIT (`commitments.ts:96`), so those 60 rows could not have
    // been produced by any writer in the system.
    for (let i = 0; i < 60; i += 1) {
      await depositOn(seed, quoteId, 100);
    }

    const claims = await claimsOn(seed, v);
    expect(claims.length, "sixty instalments, sixty episodes").toBe(60);
    expect(claims.every((c) => c.status === "ACTIVE")).toBe(true);
    expect(claims.every((c) => c.evidenceKind === "DEPOSIT")).toBe(true);
    expect(await rootsOn(seed, v), "all on ONE root").toHaveLength(1);
  });
});


// ══════════════════════════════════════════════════════════════════════════════
// PART B — WHAT M3 MUST DO. RED UNTIL IT EXISTS.
// ══════════════════════════════════════════════════════════════════════════════

describe("P2-F M3 finalization barrier — CONSUME", () => {
  test("F.1 a completed sale CONSUMES the root, stamps the sale, and leaves every claim byte-identical", async () => {
    const seed = await seedDealer("f1");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const before = await claimSnapshot(seed, v);

    const saleId = await completeQuoteOne(seed, quoteId);

    const roots = await rootsOn(seed, v);
    expect(roots).toHaveLength(1);
    expect(roots[0].status, "the deal completed into a sale").toBe("CONSUMED");
    expect(rootSaleStamp(roots[0]), "and the root names the exact sale that consumed it").toBe(String(saleId));
    expect(
      roots[0].closedAt,
      "and it records WHEN the deal ended. Without this every contract here is satisfied by an " +
        "implementation that never sets closedAt, and the field exists on the table for exactly this"
    ).toBeTruthy();
    expect(
      roots[0].closedReason,
      "and WHY — every comparable terminal transition in this lifecycle records a reason " +
        "(reservations releasedBy, deposits resolutionReason, applications cancellationReason)"
    ).toBeTruthy();
    expect(await claimSnapshot(seed, v), "B+: Phase 2 writes NO claim field at all").toBe(before);
  });

  test("F.2 a genuinely FREE walk-in car sells without inventing a deal to close", async () => {
    const seed = await seedDealer("f2");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    expect((await rootsOn(seed, v)).length, "precondition: nobody committed this car").toBe(0);

    const saleIds = await completeQuote(seed, quoteId);

    // ⚠️ THE CARDINALITY ASSERTION IS THE CONTROL. Round 2 had it; the round-3
    // rebuild dropped it, which left this "deliberate control" satisfied by an
    // implementation that returns [] and sells nothing at all.
    expect(saleIds.length, "the walk-in sale actually completes").toBe(1);
    const sale = await seed.t.run((ctx) => ctx.db.get(saleIds[0]));
    expect(sale?.vehicleId, "for this car").toBe(v);
    expect(sale?.customerId, "and this customer").toBe(seed.customerA);
    expect(
      (await seed.t.run((ctx) => ctx.db.get(v)))?.status,
      "and the car really left inventory"
    ).toBe("SOLD");
    expect(
      (await rootsOn(seed, v)).length,
      "and no root was invented to give finalization something to close"
    ).toBe(0);
  });

  test("F.3 a RIVAL customer's sale on a held car is REFUSED, with zero residue", async () => {
    const seed = await seedDealer("f3");
    const v = await vehicle(seed);
    const held = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, held, 5_000);
    const rival = await quoteFor(seed, seed.customerB, [v]);

    await expect(completeQuote(seed, rival)).rejects.toThrow();

    const roots = await rootsOn(seed, v);
    expect(roots, "still exactly one root").toHaveLength(1);
    expect(roots[0].status, "and the refusal changed nothing about it").toBe("OPEN");
    expect(roots[0].customerId).toBe(seed.customerA);
    expect((await residueOn(seed, v)).sales, "no sale row was left behind").toBe(false);
  });

  test("F.4 the SAME customer on a DIFFERENT deal is refused too — identity is the root, not the person", async () => {
    const seed = await seedDealer("f4");
    const v = await vehicle(seed);
    const held = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, held, 5_000);
    const other = await quoteFor(seed, seed.customerA, [v]);

    await expect(completeQuote(seed, other)).rejects.toThrow();

    expect((await rootsOn(seed, v))[0].status).toBe("OPEN");
    expect((await residueOn(seed, v)).sales).toBe(false);
  });

  test("F.5 a 2-car deal terminalizes each root against ITS OWN sale", async () => {
    const seed = await seedDealer("f5");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);

    await completeQuote(seed, quoteId);

    const sales = await salesByVehicle(seed);
    for (const v of [v1, v2]) {
      const root = (await rootsOn(seed, v))[0];
      expect(root.status).toBe("CONSUMED");
      expect(rootSaleStamp(root), "each car's root names the sale for THAT car").toBe(sales[String(v)]);
    }
  });

  test("F.6 a 3-car deal does the same, with three distinct stamps", async () => {
    const seed = await seedDealer("f6");
    const vs = [await vehicle(seed), await vehicle(seed), await vehicle(seed)];
    const quoteId = await quoteFor(seed, seed.customerA, vs);
    await depositOn(seed, quoteId, 9_000);
    await allocate(seed, quoteId, vs.map((vehicleId) => ({ vehicleId, amount: 3_000 })));

    await completeQuote(seed, quoteId);

    const sales = await salesByVehicle(seed);
    const stamps: string[] = [];
    for (const v of vs) {
      const root = (await rootsOn(seed, v))[0];
      expect(root.status).toBe("CONSUMED");
      expect(rootSaleStamp(root)).toBe(sales[String(v)]);
      stamps.push(rootSaleStamp(root)!);
    }
    expect(new Set(stamps).size, "three cars, three DISTINCT sales").toBe(3);
  });

  test("F.7 completion order does not change any car's outcome — including WHICH sale stamped it", async () => {
    async function run(order: 0 | 1) {
      const seed = await seedDealer(`f7-${order}`);
      const a = await vehicle(seed);
      const b = await vehicle(seed);
      const first = order === 0 ? a : b;
      const second = order === 0 ? b : a;
      const q1 = await quoteFor(seed, seed.customerA, [first]);
      const q2 = await quoteFor(seed, seed.customerB, [second]);
      await depositOn(seed, q1, 5_000);
      await depositOn(seed, q2, 5_000);
      await completeQuote(seed, q1);
      await completeQuote(seed, q2);

      const sales = await salesByVehicle(seed);
      const out: Record<string, { status: string; ownSale: boolean }> = {};
      for (const [label, v] of [["first", first], ["second", second]] as const) {
        const root = (await rootsOn(seed, v))[0];
        out[label] = {
          status: root.status,
          // Compared against THIS car's OWN sale id, not a shared literal — a
          // cross-stamped root would otherwise pass.
          ownSale: rootSaleStamp(root) === sales[String(v)],
        };
      }
      return out;
    }

    const forwards = await run(0);
    const backwards = await run(1);
    expect(forwards).toEqual({
      first: { status: "CONSUMED", ownSale: true },
      second: { status: "CONSUMED", ownSale: true },
    });
    expect(backwards).toEqual(forwards);
  });

  test("F.8a DOOR 1 sales.create — a direct completed sale terminalizes the root", async () => {
    const seed = await seedDealer("f8a");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    expect((await rootsOn(seed, v))[0]?.status, "precondition: the car is held").toBe("OPEN");

    const saleId = await directSale(seed, quoteId, v, seed.customerA);

    const root = (await rootsOn(seed, v))[0];
    expectTerminalRoot(root, { status: "CONSUMED", saleId: String(saleId), door: "sales.create" });
  });

  test("F.8b DOOR 2 sales.completeFromQuote terminalizes the root", async () => {
    const seed = await seedDealer("f8b");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    expect((await rootsOn(seed, v))[0]?.status, "precondition: the car is held").toBe("OPEN");

    const saleId = await completeQuoteOne(seed, quoteId);

    const root = (await rootsOn(seed, v))[0];
    expectTerminalRoot(root, { status: "CONSUMED", saleId: String(saleId), door: "completeFromQuote" });
  });

  /**
   * SCRUM-425 (owner ruling c21131). A draft no longer carries a quote, so
   * door 3 cannot complete a car that a quote's deposit holds — that car
   * becomes a sale through its own deal's door. The refusal names that deal,
   * leaves the root OPEN and the draft PENDING, and the quote's door then
   * consumes the root.
   */
  test("F.8c DOOR 3 sales.completeDraft refuses a car another deal holds; the holding deal completes it", async () => {
    const seed = await seedDealer("f8c");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const draftId = await createDraftFor(seed, v, seed.customerA);
    expect(
      (await rootsOn(seed, v))[0]?.status,
      "precondition: a DRAFT is not a completion — the root is still open"
    ).toBe("OPEN");

    await expect(
      seed.asUser.mutation(api.sales.completeDraft, { idempotencyKey: crypto.randomUUID(), orgId: seed.orgId, saleId: draftId })
    ).rejects.toThrow(/complete the sale on the deal that holds it/);
    expect((await rootsOn(seed, v))[0]?.status, "a refused door 3 leaves the root open").toBe("OPEN");
    const draft = await seed.t.run(async (ctx) => await ctx.db.get(draftId));
    expect(draft?.status, "a refused door 3 leaves the draft as it was").toBe("PENDING");

    const saleId = await completeQuoteOne(seed, quoteId);
    expectTerminalRoot((await rootsOn(seed, v))[0], {
      status: "CONSUMED",
      saleId: String(saleId),
      door: "completeFromQuote",
    });
  });

  /**
   * SCRUM-425 (owner ruling c21131, option C). `sales.createDraft` no longer
   * accepts `quoteId`, so a quote-linked draft — the second door that named
   * the quote's car — cannot be created at all. The validator refuses it
   * before anything is written. (This was `test.fails` F.8c2: a quote-linked
   * draft and the quote's own door left TWO sale rows on the car.)
   */
  test("F.8c2 a draft can no longer be linked to a quote", async () => {
    const seed = await seedDealer("f8c2");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);

    await expect(
      seed.asUser.mutation(api.sales.createDraft, {
        orgId: seed.orgId,
        vehicleId: v,
        customerId: seed.customerA,
        salespersonId: seed.userId,
        salePrice: PRICE,
        saleDate: Date.now(),
        quoteId,
      } as never)
    ).rejects.toThrow(/quoteId/);
    const salesForCar = await seed.t.run(async (ctx) =>
      (await ctx.db.query("sales").collect()).filter((sale) => sale.vehicleId === v)
    );
    expect(salesForCar, "the refused draft wrote no sale row").toHaveLength(0);

    // The quote's own door is the one way this car becomes a sale.
    await completeQuoteOne(seed, quoteId);
  });

  /**
   * ⚠️ MARKED `test.fails` — the remainder of the SCRUM-425 invariant ("a car
   * has at most one live sale row"), OUTSIDE the option-C ruling and tracked
   * separately as SCRUM-436. A draft with NO quote link (what SaleDialog has
   * always created) for a car a quote holds still survives that quote's own
   * completion as a stale PENDING row. No second completion or posting occurs
   * — `completeDraft` refuses the car afterwards — but neither door retires
   * the draft. When a door starts refusing or retiring it, this flips red:
   * drop `.fails` and keep it as the regression.
   */
  test.fails("F.8c3 an unlinked draft plus the quote's own completion door never yields two sales", async () => {
    const seed = await seedDealer("f8c3");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    await createDraftFor(seed, v, seed.customerA);

    let refused = false;
    try {
      await completeQuote(seed, quoteId);
    } catch {
      refused = true;
    }

    const salesForCar = await seed.t.run(async (ctx) =>
      (await ctx.db.query("sales").collect()).filter((sale) => sale.vehicleId === v)
    );
    if (refused) {
      expect(salesForCar, "a refused completion leaves only the draft").toHaveLength(1);
      expect(salesForCar[0].status).toBe("PENDING");
    } else {
      expect(salesForCar, "the quote's door must not add a second sale beside the draft").toHaveLength(1);
    }
  });

  test("F.8d DOOR 4 applications.finalizeDeal — the real financed close — terminalizes the root", async () => {
    const seed = await seedDealer("f8d");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const applicationId = await approvedApplication(seed, quoteId);
    expect(
      (await rootsOn(seed, v))[0]?.status,
      "precondition: DEPOSIT and FINANCE evidence on ONE open root"
    ).toBe("OPEN");

    const saleId = await financedSale(seed, applicationId);

    expectTerminalRoot((await rootsOn(seed, v))[0], {
      status: "CONSUMED",
      saleId: String(saleId),
      door: "finalizeDeal",
    });
  });

  test("F.9a DOOR 1 sales.create refuses a rival, with zero residue", async () => {
    const seed = await seedDealer("f9a");
    const v = await vehicle(seed);
    await depositOn(seed, await quoteFor(seed, seed.customerA, [v]), 5_000);
    const rival = await quoteFor(seed, seed.customerB, [v]);

    await expect(
      directSale(seed, rival, v, seed.customerB),
      "a direct sale must not be able to sell a car another deal holds"
    ).rejects.toThrow();

    expect((await residueOn(seed, v)).sales, "no sale row was left behind").toBe(false);
    expect((await rootsOn(seed, v))[0].customerId, "the holder is unchanged").toBe(seed.customerA);
    expect((await rootsOn(seed, v))[0].status).toBe("OPEN");
  });

  test("F.9a2 DOOR 1 with NO LINEAGE AT ALL is refused on a held car", async () => {
    const seed = await seedDealer("f9a2");
    const v = await vehicle(seed);
    await depositOn(seed, await quoteFor(seed, seed.customerA, [v]), 5_000);

    // ⚠️ A SHAPE NO OTHER DOOR CAN PRODUCE. `quoteId` is OPTIONAL on
    // sales.create (sales.ts:333), so a manual "Add Sale" can complete with no
    // lineage proof whatsoever — and prepareSaleCompletion refuses only SOLD and
    // ARCHIVED, never a held car. The authority's existing rule is the
    // consistent answer: no lineage on a held car means REFUSE.
    await expect(
      seed.asUser.mutation(api.sales.create, { idempotencyKey: crypto.randomUUID(),
        orgId: seed.orgId,
        vehicleId: v,
        customerId: seed.customerB,
        salespersonId: seed.userId,
        salePrice: PRICE,
        saleDate: Date.now(),
        status: "COMPLETED" as const,
      }),
      "an unlineaged manual sale must not be able to take a car a deal holds"
    ).rejects.toThrow();

    expect((await residueOn(seed, v)).sales).toBe(false);
    expect((await rootsOn(seed, v))[0].customerId).toBe(seed.customerA);
  });

  test("F.9b DOOR 2 sales.completeFromQuote refuses a rival, with zero residue", async () => {
    const seed = await seedDealer("f9b");
    const v = await vehicle(seed);
    await depositOn(seed, await quoteFor(seed, seed.customerA, [v]), 5_000);
    const rival = await quoteFor(seed, seed.customerB, [v]);

    await expect(completeQuote(seed, rival)).rejects.toThrow();

    expect((await residueOn(seed, v)).sales).toBe(false);
    expect((await rootsOn(seed, v))[0].customerId).toBe(seed.customerA);
  });

  test("F.9c DOOR 3 sales.completeDraft refuses a rival no later than completion", async () => {
    const seed = await seedDealer("f9c");
    const v = await vehicle(seed);
    await depositOn(seed, await quoteFor(seed, seed.customerA, [v]), 5_000);
    const rival = await quoteFor(seed, seed.customerB, [v]);

    // A draft may legitimately be created — it commits nothing. The barrier is
    // required no later than completion, so the whole sequence is the assertion.
    await expect(
      (async () => {
        const draftId = await createDraftFor(seed, v, seed.customerB);
        return await seed.asUser.mutation(api.sales.completeDraft, { idempotencyKey: crypto.randomUUID(),
          orgId: seed.orgId,
          saleId: draftId,
        });
      })()
    ).rejects.toThrow();

    expect((await rootsOn(seed, v))[0].customerId).toBe(seed.customerA);
    expect((await rootsOn(seed, v))[0].status).toBe("OPEN");
  });

  test("F.9d DOOR 4 the financed path refuses a rival at the door that acquires", async () => {
    const seed = await seedDealer("f9d");
    const v = await vehicle(seed);
    await depositOn(seed, await quoteFor(seed, seed.customerA, [v]), 5_000);
    const rival = await quoteFor(seed, seed.customerB, [v]);

    // ⚠️ THIS IS A CONTROL, NOT AN M3 CONTRACT, AND IT IS GREEN TODAY.
    //
    // On the ORDINARY rival path a competitor never reaches finalizeDeal at
    // all: `createFromQuote` acquires, and the Phase-1 authority refuses there.
    // This contract pins that, and that the refusal leaves nothing behind.
    //
    // ⚠️ IT IS NOT A CLAIM THAT COMPLETION-TIME OWNERSHIP CANNOT BREAK. An
    // earlier round argued exactly that — "an APPROVED application IS a live
    // FINANCE basis, so its car cannot belong to another root" — and it was
    // WRONG. A sale through a different door followed by a cancellation leaves
    // the root CONSUMED and the application still APPROVED, so the two fall out
    // of correspondence. F.9e drives that sequence and requires finalizeDeal to
    // refuse. Read the two together: F.9d is the ordinary path, F.9e is the
    // exception that disproves the tempting invariant.
    await expect(
      seed.asUser.mutation(api.applications.createFromQuote, { orgId: seed.orgId, quoteId: rival })
    ).rejects.toThrow();

    expect((await residueOn(seed, v)).sales).toBe(false);
    expect(
      (await seed.t.run((ctx) => ctx.db.query("financeApplications").collect())).length,
      "and no application row was left behind either"
    ).toBe(0);
    expect((await rootsOn(seed, v))[0].customerId).toBe(seed.customerA);
  });

  test("F.9e DOOR 4 finalizeDeal REFUSES once the car has legitimately moved to another deal", async () => {
    const seed = await seedDealer("f9e");
    const v = await vehicle(seed);
    const quoteA = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteA, 5_000);
    const applicationId = await approvedApplication(seed, quoteA);
    await registerHandover(seed.asUser, api, seed.orgId, applicationId);
    await seed.asUser.mutation(api.applications.registerExpectedPayment, {
      orgId: seed.orgId,
      applicationId,
      method: "CASH" as const,
      expectedDate: Date.now() + 86_400_000,
    });

    // SCRUM-69: the old sale-then-cancel route is now refused while the application is in flight
    // (F.9e-0), so the post-cancellation state (root CONSUMED, application still APPROVED) is seeded.
    const [rootA] = await rootsOn(seed, v);
    await seed.t.run((ctx) =>
      ctx.db.patch(rootA._id, {
        status: "CONSUMED",
        closedAt: Date.now(),
        closedReason: "seeded: post-cancellation state (SCRUM-69 F.9e)",
      })
    );
    expect(
      (await rootsOn(seed, v))[0].status,
      "precondition: the seeded root is CONSUMED"
    ).toBe("CONSUMED");
    expect(
      (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
      "the application is untouched"
    ).toBe("APPROVED");

    // The car is genuinely free now, so another customer legitimately takes it.
    const quoteB = await quoteFor(seed, seed.customerB, [v]);
    await depositOn(seed, quoteB, 4_000);
    expect(
      (await rootsOn(seed, v)).find((r) => r.status === "OPEN")?.customerId,
      "customer B now holds the car"
    ).toBe(seed.customerB);

    // ⚠️ THIS IS THE STATE I ARGUED WAS UNREACHABLE, AND I WAS WRONG.
    //
    // Round 3b rejected this contract on the reasoning that "an APPROVED
    // application IS a live FINANCE basis, so its car cannot belong to another
    // root". A sale-then-cancel breaks that correspondence: the root goes
    // CONSUMED and STAYS CONSUMED (F.27), while the application is never told.
    // Every finalizeDeal precondition — APPROVED, vehicleHandoverAt,
    // expectedPayment — is still satisfied, so only a COMPLETION-TIME ownership
    // check stops it selling customer B's car out from under them.
    //
    // The lesson is about evidence, not about this contract: one seat searched
    // for a sequence and failed, the other constructed one. A failed search is
    // not a proof of absence.
    await expect(
      seed.asUser.mutation(api.applications.finalizeDeal, { idempotencyKey: crypto.randomUUID(),
        orgId: seed.orgId,
        applicationId,
      }),
      "a stale APPROVED application must not be able to complete against a car another deal holds"
    ).rejects.toThrow();

    expect(
      (await rootsOn(seed, v)).find((r) => r.status === "OPEN")?.customerId,
      "customer B still holds it"
    ).toBe(seed.customerB);
    expect(
      (await seed.t.run((ctx) => ctx.db.query("sales").collect())).filter(
        (x) => x.status !== "CANCELLED"
      ),
      "and no second live sale was created"
    ).toHaveLength(0);
    expect(
      (await seed.t.run((ctx) => ctx.db.get(v)))?.status,
      "and the car did not move to SOLD"
    ).not.toBe("SOLD");
  });

  test("F.9e-0 (SCRUM-69/532) a direct sale on a car with an APPROVED finance application is REFUSED", async () => {
    const seed = await seedDealer("f9e0");
    const v = await vehicle(seed);
    const quoteA = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteA, 5_000);
    const applicationId = await approvedApplication(seed, quoteA);
    await registerHandover(seed.asUser, api, seed.orgId, applicationId);

    // This is the door F.9e used to close the deal through. The car is held by the application,
    // so it now refuses before any write; the sale -> cancel -> stale-application sequence F.9e
    // exercised is no longer reachable through the product.
    await expect(directSale(seed, quoteA, v, seed.customerA)).rejects.toMatchObject({
      data: { code: "SALE_COMPLETES_THROUGH_FINANCE_APPLICATION" },
    });
    expect((await seed.t.run((ctx) => ctx.db.query("sales").collect())).length, "no sale row").toBe(0);
    expect((await seed.t.run((ctx) => ctx.db.get(v)))?.status, "car not sold").not.toBe("SOLD");
    expect((await rootsOn(seed, v))[0].status, "root still OPEN").toBe("OPEN");
  });

  test("F.10 one sale stamps exactly one root — sale -> root provenance is a function", async () => {
    const seed = await seedDealer("f10");
    const vs = [await vehicle(seed), await vehicle(seed), await vehicle(seed)];
    const quoteId = await quoteFor(seed, seed.customerA, vs);
    await depositOn(seed, quoteId, 9_000);
    await allocate(seed, quoteId, vs.map((vehicleId) => ({ vehicleId, amount: 3_000 })));

    await completeQuote(seed, quoteId);

    const roots = await seed.t.run((ctx) => ctx.db.query("commitmentRoots").collect());
    const stamped = roots.map(rootSaleStamp).filter((s): s is string => s !== undefined);
    expect(stamped.length, "every consumed root is stamped").toBe(3);
    expect(
      new Set(stamped).size,
      "and no sale id stamps two roots — this is what lets Phase 3 look up a cancelled sale's root " +
        "by index instead of reconstructing it. Requires a by_consumed_sale index ON commitmentRoots; " +
        "today that index exists only on vehicleCommitmentClaims (schema.ts:3001)."
    ).toBe(3);
  });

  test("F.11 terminalization is monotonic — a consumed root is never reopened or re-stamped", async () => {
    const seed = await seedDealer("f11");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const saleId = await completeQuoteOne(seed, quoteId);

    const root = (await rootsOn(seed, v))[0];
    expect(root.status).toBe("CONSUMED");
    expect(rootSaleStamp(root)).toBe(String(saleId));

    // A second completion attempt on the same quote must not move it.
    await completeQuote(seed, quoteId).catch(() => undefined);

    const after = (await rootsOn(seed, v))[0];
    expect(after.status, "still CONSUMED").toBe("CONSUMED");
    expect(rootSaleStamp(after), "write-once: the first sale keeps the stamp").toBe(String(saleId));
    expect(after.closedAt, "and the original close time is not overwritten").toBe(root.closedAt);
  });

  test("F.12 finalization is indifferent to 61 live episodes — it neither scans nor patches them", async () => {
    const seed = await seedDealer("f12");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    for (let i = 0; i < 61; i += 1) {
      await depositOn(seed, quoteId, 100);
    }
    const before = await claimSnapshot(seed, v);
    expect((await claimsOn(seed, v)).length, "precondition: 61 real episodes").toBe(61);

    const saleId = await completeQuoteOne(seed, quoteId);

    const root = (await rootsOn(seed, v))[0];
    expect(root.status).toBe("CONSUMED");
    expect(rootSaleStamp(root)).toBe(String(saleId));
    expect(
      await claimSnapshot(seed, v),
      "all 61 stay ACTIVE and byte-identical — which is also why claim.status is NOT a liveness signal"
    ).toBe(before);
  });

  test("F.13 a root holding DEPOSIT and FINANCE episodes is consumed once, and neither episode moves", async () => {
    const seed = await seedDealer("f13");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const applicationId = await approvedApplication(seed, quoteId);
    const before = await claimSnapshot(seed, v);
    expect(new Set((await claimsOn(seed, v)).map((c) => c.evidenceKind))).toEqual(
      new Set(["DEPOSIT", "FINANCE"])
    );

    const saleId = await financedSale(seed, applicationId);

    const roots = await rootsOn(seed, v);
    expect(roots, "one root, consumed once — not once per evidence kind").toHaveLength(1);
    expect(roots[0].status).toBe("CONSUMED");
    expect(rootSaleStamp(roots[0])).toBe(String(saleId));
    expect(await claimSnapshot(seed, v)).toBe(before);
  });
});

test("F.40 an application that has left the in-flight set REFUSES to re-enter it, before writing anything", async () => {
  // THE PHASE-3 DEMOLITION MARKER, PROVED RATHER THAN COMMENTED.
  //
  // `REJECTED -> PENDING_DOCS` is a real, allowed, already-certified product
  // transition, and M3 made rejection terminalize the root. That combination
  // produces an application that is finance-LIVE again while nothing holds its
  // car:
  //
  //     hasLiveCommitmentBasis  -> held      (the FINANCE arm reads the status)
  //     resolveOwnership        -> FREE      (the root is terminal forever)
  //
  // The two halves of the authority contradict each other, and the damage needs
  // no rival at all: the car really is free, the completion barrier correctly
  // passes, and `consumeRootForSale` finds no OPEN root and returns silently BY
  // DESIGN — so the financed sale completes carrying no `consumedBySaleId`, the
  // one stamp Phase 3 uses to walk a cancelled sale back to the deal that made
  // it.
  //
  // ⚠️ REACQUIRING THE CAR HERE WAS IMPLEMENTED AND REJECTED ON A PHASE
  // BOUNDARY. Restoring a commitment is Phase-3 work: which episode comes back,
  // what its typed predecessor is, and how a sale-consumed episode is restored
  // exactly are all Phase-3 semantics. A Phase-2 reacquisition has to guess
  // them, and a guess that writes roots is precisely the distributed inference
  // this program exists to delete. So the door fails closed until Phase 3
  // supplies canonical restoration.
  //
  // ⚠️ THE CAPABILITY IS DEFERRED, NOT DELETED. `REJECTED -> PENDING_DOCS`
  // stays in `VALID_STATUS_TRANSITIONS` as the record that the product wants
  // it; what this contract pins is that until Phase 3 it must refuse rather
  // than ship a live application owning nothing.
  const seed = await seedDealer("f40");
  const v = await vehicle(seed);
  const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);

  const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
    orgId: seed.orgId,
    quoteId,
  });
  expect((await rootsOn(seed, v))[0].status, "precondition: the deal holds the car").toBe("OPEN");

  await seed.asUser.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "REJECTED" as const,
  });
  const released = (await rootsOn(seed, v))[0];
  expect(
    released.status,
    "precondition: rejection terminalizes the root — M3's own behaviour, preserved"
  ).toBe("RELEASED");

  const rootsBefore = await rootsOn(seed, v);
  const claimsBefore = await claimSnapshot(seed, v);
  const logsBefore = await seed.t.run(async (ctx) =>
    (await ctx.db.query("applicationStatusLog").collect()).length
  );

  await expect(
    seed.asUser.mutation(api.applications.updateStatus, {
      orgId: seed.orgId,
      applicationId,
      status: "PENDING_DOCS" as const,
    }),
    "an application that has left the finance pipeline cannot re-enter it in Phase 2"
  ).rejects.toThrow();

  // ⚠️ WHOLE-WORLD ZERO RESIDUE. The refusal is placed ABOVE the status patch
  // and the audit insert, so nothing here depends on Convex rolling the
  // mutation back. These assertions would still hold if the runtime guarantee
  // vanished — which is the difference between refusing by construction and
  // refusing by recovery, and the reason the check does not sit next to the
  // acquisition it replaced.
  expect(
    (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
    "the application stays REJECTED"
  ).toBe("REJECTED");
  expect(
    await seed.t.run(async (ctx) =>
      (await ctx.db.query("applicationStatusLog").collect()).length
    ),
    "no audit row was written"
  ).toBe(logsBefore);
  expect(await rootsOn(seed, v), "no root was opened, and the terminal one is untouched").toEqual(
    rootsBefore
  );
  expect(await claimSnapshot(seed, v), "no claim episode was written").toBe(claimsBefore);
  expect(
    await seed.t.run((ctx) => ctx.db.get(released._id)),
    "the released root is a closed fact, byte-identical"
  ).toEqual(released);
});

test("F.41 rejection frees the car for a rival, and the rejected deal still cannot take it back", async () => {
  // THE MATCHED CONTROL PAIR, and the reason the refusal above is a containment
  // rather than a lock-up. Rejection really does free the car — a second
  // customer may legitimately acquire it through a normal door — and the
  // refused resubmission leaves the rival's commitment completely untouched.
  //
  // Without the first half, an implementation that simply froze the vehicle
  // after any rejection would satisfy F.40 while breaking the product. Without
  // the second, the refusal could be passing for the wrong reason.
  const seed = await seedDealer("f41");
  const v = await vehicle(seed);
  const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
  const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
    orgId: seed.orgId,
    quoteId,
  });
  await seed.asUser.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "REJECTED" as const,
  });
  expect(
    (await rootsOn(seed, v)).filter((r) => r.status === "OPEN").length,
    "precondition: rejection left the car genuinely FREE"
  ).toBe(0);

  // A RIVAL takes the freed car. This is legitimate and must stay legitimate.
  const rivalQuote = await quoteFor(seed, seed.customerB, [v]);
  await depositOn(seed, rivalQuote, 5_000);
  expect(
    (await rootsOn(seed, v)).filter((r) => r.status === "OPEN").length,
    "a rival may acquire the car rejection released"
  ).toBe(1);

  const rootsBefore = await rootsOn(seed, v);
  const claimsBefore = await claimSnapshot(seed, v);
  const logsBefore = await seed.t.run(async (ctx) =>
    (await ctx.db.query("applicationStatusLog").collect()).length
  );

  await expect(
    seed.asUser.mutation(api.applications.updateStatus, {
      orgId: seed.orgId,
      applicationId,
      status: "PENDING_DOCS" as const,
    }),
    "the rejected deal cannot resubmit onto a car the rival now holds"
  ).rejects.toThrow();

  expect(
    (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
    "the refused application stays REJECTED"
  ).toBe("REJECTED");
  expect(await rootsOn(seed, v), "the rival's root is untouched").toEqual(rootsBefore);
  expect(await claimSnapshot(seed, v), "and the rival's claim episode is untouched").toBe(
    claimsBefore
  );
  expect(
    await seed.t.run(async (ctx) =>
      (await ctx.db.query("applicationStatusLog").collect()).length
    ),
    "and no orphaned audit row survives"
  ).toBe(logsBefore);
});

test("F.42 an ordinary in-flight transition is untouched by the containment", async () => {
  // THE BOUND ON THE REFUSAL, and the assertion that makes F.40 a containment
  // instead of a blanket freeze on `updateStatus`.
  //
  // The refusal is derived from `IN_FLIGHT_FINANCE_STATUSES` — !wasInFlight &&
  // isInFlight — not from a hardcoded `REJECTED -> PENDING_DOCS` pair, so a
  // later edit to the transition map cannot open a second re-entry door it
  // does not cover. The flip side is that a mutant widening the predicate to
  // `isInFlight` alone, or to every transition, would break real finance work.
  // `UNDER_REVIEW -> PENDING_DOCS` is in-flight on BOTH sides — the deal never
  // left the pipeline — so it must still be allowed, and must move no roots.
  const seed = await seedDealer("f42");
  const v = await vehicle(seed);
  const quoteId = await quoteFor(seed, seed.customerA, [v]);
  const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
    orgId: seed.orgId,
    quoteId,
  });

  await seed.asUser.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "UNDER_REVIEW" as const,
  });

  const rootsBefore = await rootsOn(seed, v);
  const claimsBefore = await claimSnapshot(seed, v);

  // Back to PENDING_DOCS: still inside the in-flight set on both sides.
  await seed.asUser.mutation(api.applications.updateStatus, {
    orgId: seed.orgId,
    applicationId,
    status: "PENDING_DOCS" as const,
  });

  expect(
    (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
    "an in-flight -> in-flight transition is still allowed"
  ).toBe("PENDING_DOCS");
  expect(
    (await rootsOn(seed, v)).filter((r) => r.status === "OPEN").length,
    "and the deal still holds its car throughout"
  ).toBe(1);
  expect(await rootsOn(seed, v), "no root moved").toEqual(rootsBefore);
  expect(await claimSnapshot(seed, v), "and no claim episode was written").toBe(claimsBefore);
});

describe("P2-F M3 finalization barrier — RELEASE", () => {
  /**
   * The shared shape of D1-D7 when the released basis is the ONLY one holding
   * the car: the root must end RELEASED, no sale may exist, and no claim may
   * move. Each door gets its own `test()` so a failure names the door.
   */
  async function expectSoleBasisReleases(
    seed: Seed,
    v: Id<"vehicles">,
    door: () => Promise<unknown>,
    doorName: string
  ) {
    const before = await claimSnapshot(seed, v);
    expect((await rootsOn(seed, v))[0]?.status, `precondition: ${doorName} starts from an OPEN root`).toBe("OPEN");

    await door();

    const roots = await rootsOn(seed, v);
    expect(roots, `${doorName}: still exactly one root`).toHaveLength(1);
    expectTerminalRoot(roots[0], { status: "RELEASED", door: doorName });
    expect(await salesCount(seed), `${doorName}: no sale exists`).toBe(0);
    expect(await claimSnapshot(seed, v), `${doorName}: B+ writes no claim field`).toBe(before);
  }

  test("F.14 D1 refunding the sole deposit RELEASES the root", async () => {
    const seed = await seedDealer("f14");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    await expectSoleBasisReleases(seed, v, () => releaseDeposit(seed, depositId, "REFUNDED"), "deposits.release REFUNDED");
  });

  test("F.15 D2 forfeiting the sole deposit RELEASES the root", async () => {
    const seed = await seedDealer("f15");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    await expectSoleBasisReleases(seed, v, () => releaseDeposit(seed, depositId, "FORFEITED"), "deposits.release FORFEITED");
  });

  test("F.16 D3 voiding the sole deposit RELEASES the root", async () => {
    const seed = await seedDealer("f16");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    await expectSoleBasisReleases(seed, v, () => voidDeposit(seed, depositId), "deposits.voidDeposit");
  });

  test("F.17 D5 releasing the sole reservation RELEASES the root", async () => {
    const seed = await seedDealer("f17");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA, { depositAmount: 1_000 });
    await expectSoleBasisReleases(seed, v, () => releaseReservation(seed, reservationId), "vehicles.releaseReservation");
  });

  test("F.18 D6 rejecting the sole finance application RELEASES the root", async () => {
    const seed = await seedDealer("f18");
    const v = await vehicle(seed);
    const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });
    await expectSoleBasisReleases(seed, v, () => rejectApplication(seed, applicationId), "updateStatus(REJECTED)");
  });

  test("F.19 D7 cancelling the sole finance application RELEASES the root", async () => {
    const seed = await seedDealer("f19");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });
    await expectSoleBasisReleases(seed, v, () => cancelApplication(seed, applicationId), "cancelApplication");
  });

  test("F.20 D4 SCRUM-199: a never-sold car leaving a multi-car deal RELEASES its root while the money stays undecided", async () => {
    const seed = await seedDealer("f20");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    const depositId = await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);

    await releaseVehicle(seed, quoteId, v1);

    // D4 is the ONE door outside the shared release helper, because it needs a
    // multi-car fixture — which is exactly how it slipped the audit contract
    // every other door gets. It asserts through the same helper here.
    expectTerminalRoot((await rootsOn(seed, v1))[0], {
      status: "RELEASED",
      door: "releaseVehicleAllocation — the car is free the moment it leaves the deal",
    });
    expect(
      (await rootsOn(seed, v2))[0].status,
      "and the car still on the deal is untouched — release is per-car, not per-quote"
    ).toBe("OPEN");
    expect(
      (await seed.t.run((ctx) => ctx.db.get(depositId)))?.status,
      "THE ROOT LOCKS THE CAR, IT DOES NOT LOCK THE CASH — the money is still HELD and undecided"
    ).toBe("HELD");
    expect(
      (await holdsOn(seed, v1)).some((h) => h.allocationStatus === "RELEASED_AWAITING_DECISION"),
      "the slice is awaiting a human decision"
    ).toBe(true);
  });

  test("F.21 a RIVAL can then genuinely acquire AND SELL that released car", async () => {
    const seed = await seedDealer("f21");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);
    await releaseVehicle(seed, quoteId, v1);
    expect((await rootsOn(seed, v1))[0].status, "precondition: released").toBe("RELEASED");

    // The rival's acquisition AND completion are asserted steps, not setup — if
    // either throws, this contract fails at its own assertion.
    const rivalQuote = await quoteFor(seed, seed.customerB, [v1]);
    await expect(depositOn(seed, rivalQuote, 4_000), "the rival may acquire it").resolves.toBeDefined();
    const rivalSale = await completeQuoteOne(seed, rivalQuote);

    const roots = await rootsOn(seed, v1);
    expect(roots.length, "a historical RELEASED root plus the rival's own").toBe(2);
    const open = roots.filter((r) => r.status !== "RELEASED");
    expect(open, "exactly one non-released root").toHaveLength(1);
    expect(open[0].customerId, "and it belongs to the rival").toBe(seed.customerB);
    expect(open[0].status, "which their sale then consumed").toBe("CONSUMED");
    expect(rootSaleStamp(open[0])).toBe(String(rivalSale));
  });

  test("F.22 and the original customer's money then cannot be returned to a car somebody else took", async () => {
    const seed = await seedDealer("f22");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);
    await releaseVehicle(seed, quoteId, v1);
    expect(
      (await rootsOn(seed, v1))[0].status,
      "precondition: the released car is genuinely free, or the rival below cannot acquire it at all"
    ).toBe("RELEASED");
    const rivalQuote = await quoteFor(seed, seed.customerB, [v1]);
    await expect(
      depositOn(seed, rivalQuote, 4_000),
      "the rival legitimately takes the freed car"
    ).resolves.toBeDefined();

    const hold = (await holdsOn(seed, v1)).find(
      (h) => h.allocationStatus === "RELEASED_AWAITING_DECISION"
    );
    expect(hold, "precondition: a slice is awaiting a decision").toBeDefined();

    await expect(
      seed.asUser.mutation(api.deposits.resolveReleasedAllocation, {
        orgId: seed.orgId,
        holdId: hold!._id,
        treatment: "REALLOCATE_TO_VEHICLE" as const,
        toVehicleId: v1,
        reason: "put it back on the original car",
      }),
      "reacquisition must refuse — somebody else legitimately holds the car now"
    ).rejects.toThrow();
  });

  // ── the ruling: releasing ONE basis does not free a car another basis holds ──

  test("F.23 refunding the deposit while the FINANCE application is live keeps the root OPEN", async () => {
    const seed = await seedDealer("f23");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    const applicationId = await approvedApplication(seed, quoteId);

    await releaseDeposit(seed, depositId, "REFUNDED");

    const app = await seed.t.run((ctx) => ctx.db.get(applicationId));
    expect(app?.status, "the money operation must not silently kill the finance workflow").toBe("APPROVED");
    expect(
      (await seed.t.run((ctx) => ctx.db.get(depositId)))?.status,
      "and the refund itself genuinely succeeded"
    ).toBe("REFUNDED");
    expect(
      (await rootsOn(seed, v))[0].status,
      "an independent live basis still holds the car, so the root stays OPEN"
    ).toBe("OPEN");

    const rival = await quoteFor(seed, seed.customerB, [v]);
    await expect(
      completeQuote(seed, rival),
      "and a rival is still refused — see the header on why refusal at the completion doors is Phase-2 scope"
    ).rejects.toThrow();

    // ⚠️ THE HALF ABOVE IS NOT SELF-SUFFICIENT. "Root stays OPEN" is also true
    // today, for the wrong reason: nothing releases anything yet. The contract
    // is only differential once it carries through to the release, so it does.
    await cancelApplication(seed, applicationId);
    expect(
      (await rootsOn(seed, v))[0].status,
      "and once the finance basis goes too, the car is genuinely free"
    ).toBe("RELEASED");
  });

  test("F.24 releasing the reservation while the FINANCE application is live keeps the root OPEN", async () => {
    const seed = await seedDealer("f24");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
      adoptReservationId: reservationId,
    });

    await releaseReservation(seed, reservationId);

    expect(
      (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
      "releaseReservation releases the reservation, not the finance application"
    ).toBe("PENDING_DOCS");
    expect(
      (await rootsOn(seed, v))[0].status,
      "reservation RELEASED + finance still in flight => root stays OPEN"
    ).toBe("OPEN");

    // Differential, for the same reason as F.23: staying OPEN is also today's
    // behaviour. Only carrying through to the release distinguishes them.
    await cancelApplication(seed, applicationId);
    expect(
      (await rootsOn(seed, v))[0].status,
      "and once the finance basis goes too, the reservation-origin root releases"
    ).toBe("RELEASED");
  });

  test("F.25 liveness is the HOLD, not the row — a rejection releases the root while the deposit still exists", async () => {
    const seed = await seedDealer("f25");
    const v = await vehicle(seed);
    const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });

    await rejectApplication(seed, applicationId);

    const deposit = await seed.t.run((ctx) => ctx.db.get(depositId));
    expect(deposit, "the deposit ROW is still there").toBeDefined();
    expect(deposit?.status, "and its money is still HELD, awaiting a human decision").toBe("HELD");
    expect(deposit?.holdActive, "but it holds no car — G.8: the rejection cleared it").toBe(false);
    expect(
      (await rootsOn(seed, v))[0].status,
      "so NOTHING holds the car and the root releases. A predicate that asked " +
        "'does a deposit exist' instead of 'is a hold live' would strand this car forever"
    ).toBe("RELEASED");
    expect(await salesCount(seed), "and no sale was ever created").toBe(0);
    await expect(
      depositOn(seed, await quoteFor(seed, seed.customerB, [v]), 4_000),
      "the next customer can have it"
    ).resolves.toBeDefined();
  });

  test("F.26 EXPLICIT VEHICLE RELEASE IS STRICTER — it REFUSES while a live RESERVATION basis holds the car", async () => {
    const seed = await seedDealer("f26");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    const depositId = await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);
    // A reservation on v1, proving lineage to the SAME deal so it JOINS rather
    // than being refused. FINANCE cannot be used here: an application supports
    // exactly one vehicle, so it cannot coexist with a multi-car allocation —
    // which is itself why the reservation branch of the ruling needs its own
    // contract rather than being assumed symmetric with the finance branch.
    const reservationId = await reserve(seed, v1, seed.customerA, {
      dealQuoteId: quoteId,
      dealDepositId: depositId,
    });
    const claimsBefore = await claimSnapshot(seed, v1);
    const holdsBefore = (await holdsOn(seed, v1)).length;

    await expect(
      releaseVehicle(seed, quoteId, v1),
      '"take this car out of this deal" does not get to end a reservation nobody released'
    ).rejects.toThrow();

    expect(
      (await seed.t.run((ctx) => ctx.db.get(reservationId)))?.status,
      "the reservation is untouched — the operator must end that workflow explicitly first"
    ).toBe("ACTIVE");
    expect((await rootsOn(seed, v1))[0].status, "and the root is untouched").toBe("OPEN");
    expect(await claimSnapshot(seed, v1), "zero residue: no claim written").toBe(claimsBefore);
    expect((await holdsOn(seed, v1)).length, "zero residue: no hold row added or removed").toBe(holdsBefore);
    expect(
      (await holdsOn(seed, v1)).some((h) => h.allocationStatus === "RELEASED_AWAITING_DECISION"),
      "zero residue: the slice was NOT put into limbo by a refused call"
    ).toBe(false);

    // And the way out exists: end the reservation, then the release works.
    await releaseReservation(seed, reservationId);
    await expect(
      releaseVehicle(seed, quoteId, v1),
      "the rule and its way out ship together — a refusal with no reachable remedy is a blocker"
    ).resolves.toBeDefined();
    expect((await rootsOn(seed, v1))[0].status).toBe("RELEASED");
  });

  test("F.34 after the application ends, a rival can genuinely start a NEW one — REJECTED and CANCELLED", async () => {
    for (const ending of ["REJECTED", "CANCELLED"] as const) {
      const seed = await seedDealer(`f34-${ending}`);
      const v = await vehicle(seed);
      const q1 = await financedQuoteFor(seed, seed.customerA, [v]);
      const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
        orgId: seed.orgId,
        quoteId: q1,
      });

      if (ending === "REJECTED") await rejectApplication(seed, applicationId);
      else await cancelApplication(seed, applicationId);

      expect(
        (await rootsOn(seed, v))[0].status,
        `${ending}: the sole basis is gone, so the car is free`
      ).toBe("RELEASED");

      const q2 = await quoteFor(seed, seed.customerB, [v]);
      expect(
        await seed.asUser.mutation(api.applications.createFromQuote, {
          orgId: seed.orgId,
          quoteId: q2,
        }),
        `${ending}: proven by a NEW application succeeding, not by reading the old row's status. ` +
          "This is where the finance in-flight set and the root release must agree — if they " +
          "disagree the car is refused by one authority while the other thinks it is free"
      ).toBeDefined();
    }
  });

  test("F.28 D8 the reservation-expiry SWEEP releases a sole-basis root", async () => {
    const seed = await seedDealer("f28");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA, { depositAmount: 1_000 });
    await seed.t.run((ctx) => ctx.db.patch(reservationId, { expiresAt: Date.now() - 60_000 }));
    expect((await rootsOn(seed, v))[0].status, "precondition: held").toBe("OPEN");

    await seed.t.mutation(internal.vehicles.expireReservations, {});

    expectTerminalRoot((await rootsOn(seed, v))[0], {
      status: "RELEASED",
      door: "expireReservations — an expired reservation is not live (the sweep's own query is the " +
        "spec), so the car is free; otherwise the root is locked forever with no door that can reach it",
    });
    expect(await salesCount(seed), "expiry is not a sale").toBe(0);
    // Preserved from the retired G.12c: the sweep still does its own job.
    expect(
      (await seed.t.run((ctx) => ctx.db.get(reservationId)))?.status,
      "and the reservation row itself is EXPIRED"
    ).toBe("EXPIRED");
  });

  test("F.46 D8 one AMBIGUOUS car must not roll back the whole CROSS-TENANT sweep", async () => {
    // ⚠️ THE SWEEP IS THE ONLY DOOR IN THIS SYSTEM THAT IS NOT SINGLE-TENANT.
    // `expireReservations` selects on `by_status_expiresAt` with NO orgId in the
    // index range, so one batch spans every dealership on the deployment, and
    // one Convex mutation is one transaction. M3 put a call that THROWS inside
    // that loop: `releaseRootIfNoLiveBasis` -> `openRootForFinalization`, which
    // refuses AMBIGUOUS ownership by design.
    //
    // Three individually-reasonable properties compose into a cross-tenant
    // outage:
    //
    //   one transaction        -> a late throw rolls back rows already done
    //   no tenant in the query -> the victim is a DIFFERENT dealership
    //   row stays ACTIVE       -> the next sweep re-selects it, forever
    //
    // So a single corrupt car anywhere on the deployment permanently starves
    // reservation expiry for everyone, taking the money-adjacent expired-deposit
    // manager notification down with it.
    //
    // ⚠️ REFUSING IS STILL RIGHT — the fix is not to make the authority lenient.
    // A car with two OPEN roots is one car promised to two deals, and choosing
    // between them would launder the corruption into a terminal state. What is
    // wrong is coupling that refusal transactionally to unrelated tenants. The
    // reservation's clock expiry is an OBJECTIVE SOURCE FACT that does not
    // depend on who owns the car, so it must still be materialized; only the
    // ROOT decision is withheld, and withheld loudly.
    //
    // ⚠️ AND THE SKIP IS TYPED, NOT DEFENSIVE. It branches on
    // `Ownership.kind === "AMBIGUOUS"` from the canonical authority — not a
    // try/catch around the finalizer, and not a match on the human error string.
    // A blanket catch here would swallow the genuine bugs this sweep should
    // surface, and a string match would silently stop working the day someone
    // improves the wording.
    //
    // F.38 already proves the AMBIGUOUS refusal fires — but only through
    // `deposits.release`, a SINGLE-ENTITY door. A guard proven in a single-scope
    // caller says nothing about the same guard inside a batch caller, which is
    // exactly how this reached review.
    const seed = await seedDealer("f46");

    // ── ORG A: an ordinary dealership with an ordinary expired reservation.
    const vA = await vehicle(seed);
    const resA = await reserve(seed, vA, seed.customerA, { depositAmount: 1_000 });
    await seed.t.run((ctx) => ctx.db.patch(resA, { expiresAt: Date.now() - 60_000 }));
    expect((await rootsOn(seed, vA))[0].status, "precondition: org A holds its car").toBe("OPEN");

    // ── ORG B: a SECOND TENANT sharing the batch, whose car is corrupt.
    const now = Date.now();
    const orgB = await seed.t.run((ctx) =>
      ctx.db.insert("organizations", { name: "Dealer f46 B", createdAt: now })
    );
    const userB = await seed.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "user_f46b", email: "f46b@test.com", name: "B User" })
    );
    // ⚠️ ORG B IS INTERNALLY CONSISTENT — its own manager, its own customer, its
    // own car, its own deposit. The ONLY thing wrong with org B is its two OPEN
    // roots. Cross-linking ids between orgs is a DIFFERENT defect (SCRUM-206)
    // and deliberately not exercised here: mixing the two would make a failure
    // ambiguous about which bug it caught.
    //
    // The manager exists so `notifyManagers` can actually fire. Without a
    // membership holding `manage:users` the notification silently cannot be
    // produced, and an assertion that it happened would pass for the wrong
    // reason — which is exactly the hole both reviewer seats found here.
    const roleB = await seed.t.run((ctx) =>
      ctx.db.insert("roles", { orgId: orgB, name: "B Manager", permissions: ["manage:users"] })
    );
    await seed.t.run((ctx) =>
      ctx.db.insert("memberships", { orgId: orgB, userId: userB, roleId: roleB })
    );
    const customerB = await seed.t.run((ctx) =>
      ctx.db.insert("customers", {
        orgId: orgB,
        firstName: "Bravo",
        lastName: "Customer",
        phone: "+962792214699",
        createdAt: now,
      })
    );
    const vB = await seed.t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId: orgB,
        vin: "3VWFA7AT999111ZZ",
        make: "Toyota",
        model: "RAV4",
        year: 2023,
        color: "White",
        fuelType: "Gasoline",
        transmission: "Automatic",
        mileage: 90,
        purchasePrice: 20_000,
        sellingPrice: 30_000,
        status: "RESERVED" as const,
        createdAt: now,
      })
    );
    // TWO OPEN roots — corrupt by construction, exactly as F.38 builds it. No
    // writer produces this, which is the whole reason the AMBIGUOUS branch exists.
    for (let i = 0; i < 2; i += 1) {
      await seed.t.run((ctx) =>
        ctx.db.insert("commitmentRoots", {
          orgId: orgB,
          vehicleId: vB,
          customerId: customerB,
          status: "OPEN" as const,
          openedAt: now - 9_000,
          openedBy: userB,
        })
      );
    }
    const depositB = await seed.t.run((ctx) =>
      ctx.db.insert("deposits", {
        orgId: orgB,
        vehicleId: vB,
        customerId: customerB,
        amount: 1_000,
        status: "HELD" as const,
        holdActive: true,
        createdBy: userB,
        createdAt: now,
      })
    );
    const resB = await seed.t.run((ctx) =>
      ctx.db.insert("vehicleReservations", {
        orgId: orgB,
        vehicleId: vB,
        customerId: customerB,
        status: "ACTIVE" as const,
        reservedBy: userB,
        reservedAt: now - 10_000,
        expiresAt: now - 60_000,
        depositId: depositB,
      })
    );
    expect(
      (await seed.t.run((ctx) => ctx.db.get(vB)))?.status,
      "precondition: org B's car is projected RESERVED before the sweep"
    ).toBe("RESERVED");

    const rootsBBefore = await seed.t.run(async (ctx) =>
      (await ctx.db.query("commitmentRoots").collect()).filter(
        (r) => String(r.vehicleId) === String(vB)
      )
    );
    expect(rootsBBefore, "precondition: org B's car really is ambiguous").toHaveLength(2);

    // ── THE SWEEP. One batch, both tenants.
    //
    // ⚠️ THE DIAGNOSTIC IS PART OF THE CONTRACT, NOT DECORATION. Withholding the
    // root decision is only defensible because it is recorded; a silent skip
    // would leave corruption invisible with no alerting path behind it. So the
    // log line is asserted, not assumed.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let loggedCalls: unknown[][] = [];
    try {
      await expect(
        seed.t.mutation(internal.vehicles.expireReservations, {}),
        "one corrupt car must not abort the sweep"
      ).resolves.toBeDefined();
      // Snapshot BEFORE restoring: `mockRestore` resets the mock, which clears
      // `mock.calls` along with it — asserting afterwards silently reads zero.
      loggedCalls = errorSpy.mock.calls.map((call) => [...call]);
    } finally {
      errorSpy.mockRestore();
    }

    // ── ORG A is not collateral damage.
    expect(
      (await seed.t.run((ctx) => ctx.db.get(resA)))?.status,
      "org A's reservation still expires"
    ).toBe("EXPIRED");
    expectTerminalRoot((await rootsOn(seed, vA))[0], {
      status: "RELEASED",
      door: "expireReservations — org A's root is eligible and must still terminalize, " +
        "even though another tenant in the same batch is corrupt",
    });

    // ── ORG B's SOURCE facts are materialized: the clock does not care who owns
    // the car, and leaving the row ACTIVE is what made this permanent.
    expect(
      (await seed.t.run((ctx) => ctx.db.get(resB)))?.status,
      "org B's reservation expires on its own clock — the source fact is not owned by the root"
    ).toBe("EXPIRED");
    expect(
      (await seed.t.run((ctx) => ctx.db.get(depositB)))?.holdActive,
      "and its deposit vehicle-hold is lifted, as it would be for any other expiry"
    ).toBe(false);

    // ⚠️ THE PROJECTION CONSEQUENCE. Kills M46a — an implementation that skips
    // `syncVehicleHoldStatus` on the ambiguous branch. AVAILABLE is the TRUTHFUL
    // answer once no live reservation or deposit hold remains: the reservation
    // really did expire. Leaving it RESERVED would preserve a rollback artifact,
    // not a real hold — that stale RESERVED was a symptom of the very bug this
    // corrects. Canonical ownership is a separate layer and still refuses:
    // `resolveActingRoot` rejects AMBIGUOUS before any root selection, so a
    // vehicle that looks bookable here still cannot be acquired.
    expect(
      (await seed.t.run((ctx) => ctx.db.get(vB)))?.status,
      "the hold projection is recomputed truthfully even though the root decision was withheld"
    ).toBe("AVAILABLE");

    // ⚠️ THE NOTIFICATION CONSEQUENCE. Kills M46b — an implementation that skips
    // `notifyManagers` on the ambiguous branch. Org B's manager is owed the same
    // expired-deposit notice any other dealership would get; the money question
    // (refund vs forfeit) is untouched by the root corruption.
    const orgBNotes = await seed.t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter(
        (n) => String(n.orgId) === String(orgB)
      )
    );
    expect(orgBNotes, "org B's manager is notified exactly once").toHaveLength(1);
    expect(orgBNotes[0].type, "and it is the ordinary expired-deposit notice").toBe(
      "deposit.expired"
    );
    expect(
      JSON.stringify(orgBNotes[0].data),
      "carrying org B's OWN vehicle and customer labels"
    ).toContain("Bravo");

    // ⚠️ THE DIAGNOSTIC CONSEQUENCE. Kills M46c — deleting the typed
    // `resolveOwnership` pre-check and rescuing the strict finalizer with a
    // blanket `try/catch` instead. That mutant satisfies every assertion above,
    // because the world ends up in the same state; what it destroys is the
    // DISTINCTION between "the authority told us this car is ambiguous" and
    // "something threw and we swallowed it". Only the structured payload can
    // tell those apart, so the payload is the contract.
    const ambiguousLogs = loggedCalls.filter((call) =>
      String(call[0]).includes("ambiguous commitment ownership")
    );
    expect(ambiguousLogs, "the withheld decision is recorded exactly once").toHaveLength(1);
    expect(
      ambiguousLogs[0][1],
      "with the structured context a human needs to find the corrupt car"
    ).toMatchObject({
      orgId: orgB,
      vehicleId: vB,
      reservationId: resB,
      openRootCount: 2,
    });

    // ── BUT NOT ONE ROOT MOVED. Byte-identical, so the corruption is preserved
    // intact for a human to repair rather than half-resolved by a sweep.
    const rootsBAfter = await seed.t.run(async (ctx) =>
      (await ctx.db.query("commitmentRoots").collect()).filter(
        (r) => String(r.vehicleId) === String(vB)
      )
    );
    expect(
      rootsBAfter,
      "the ambiguous roots are untouched — no choosing, no releasing, no consuming"
    ).toEqual(rootsBBefore);

    // ── AND THE POISON ROW IS GONE FROM THE ELIGIBLE SET. Without this the sweep
    // still converges to permanent starvation, one run later.
    await expect(
      seed.t.mutation(internal.vehicles.expireReservations, {}),
      "a second sweep cannot re-select the now-EXPIRED corrupt reservation"
    ).resolves.toBeDefined();
    expect(
      await seed.t.run(async (ctx) =>
        (await ctx.db.query("commitmentRoots").collect()).filter(
          (r) => String(r.vehicleId) === String(vB)
        )
      ),
      "and it still moved no root on the second pass"
    ).toEqual(rootsBBefore);
  });

  test("F.29 D9 the INLINE expiry sweep inside createReservation does the same", async () => {
    const seed = await seedDealer("f29");
    const v = await vehicle(seed);
    const first = await reserve(seed, v, seed.customerA, { depositAmount: 1_000 });
    await seed.t.run((ctx) => ctx.db.patch(first, { expiresAt: Date.now() - 60_000 }));

    // A different customer walks in and reserves the same car. createReservation
    // sweeps the stale reservation inline (vehicles.ts:1592) BEFORE acquiring —
    // so this call is itself the contract: today the authority refuses it,
    // because the sweep retires the reservation and leaves the root open.
    await expect(
      reserve(seed, v, seed.customerB, { depositAmount: 1_000 }),
      "the inline sweep must retire the expired deal's ROOT, not just its reservation row, " +
        "or the next real customer is refused a car nobody holds"
    ).resolves.toBeDefined();

    const roots = await rootsOn(seed, v);
    const released = roots.filter((r) => r.status === "RELEASED");
    const open = roots.filter((r) => r.status === "OPEN");
    expect(released, "the expired deal's root is closed by the sweep that expired it").toHaveLength(1);
    expect(released[0].customerId).toBe(seed.customerA);
    expectTerminalRoot(released[0], { status: "RELEASED", door: "createReservation inline sweep" });
    expect(open, "and exactly one live root remains").toHaveLength(1);
    expect(open[0].customerId, "belonging to the customer who actually has the car").toBe(seed.customerB);
  });

  test("F.30 expiry does NOT release a root another live basis still holds", async () => {
    const seed = await seedDealer("f30");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
      adoptReservationId: reservationId,
    });
    await seed.t.run((ctx) => ctx.db.patch(reservationId, { expiresAt: Date.now() - 60_000 }));

    await seed.t.mutation(internal.vehicles.expireReservations, {});

    expect(
      (await seed.t.run((ctx) => ctx.db.get(applicationId)))?.status,
      "an expiry sweep must not cancel a finance application"
    ).toBe("PENDING_DOCS");
    expect(
      (await rootsOn(seed, v))[0].status,
      "the reservation basis died on the clock; the finance basis did not"
    ).toBe("OPEN");

    // ⚠️ Differential, for the same reason as F.23/F.24: "stays OPEN" is also
    // today's behaviour, so the contract only means something once it carries
    // through to the release.
    await cancelApplication(seed, applicationId);
    expect(
      (await rootsOn(seed, v))[0].status,
      "and once the finance basis ends too, the root finally releases"
    ).toBe("RELEASED");
  });

  test("F.31 SOFT-DELETING a committed car is REFUSED", async () => {
    const seed = await seedDealer("f31");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
    });

    await expect(
      seed.asUser.mutation(api.vehicles.softDelete, { orgId: seed.orgId, vehicleId: v }),
      "removing a car from inventory while a deal holds it strands the root where no door can reach it. " +
        "The correct outcome is REFUSAL, not release — the operator ends the deal explicitly first"
    ).rejects.toThrow();

    expect((await seed.t.run((ctx) => ctx.db.get(v)))?.isDeleted ?? false).toBe(false);
    expect((await rootsOn(seed, v))[0].status).toBe("OPEN");

    // And the way out exists.
    await cancelApplication(seed, applicationId);
    expect((await rootsOn(seed, v))[0].status, "the deal is ended properly").toBe("RELEASED");
    await expect(
      seed.asUser.mutation(api.vehicles.softDelete, { orgId: seed.orgId, vehicleId: v }),
      "and only then may the car leave inventory"
    ).resolves.toBeDefined();
  });

  test("F.32 completing a quote whose line was RELEASED refuses as a whole, with no partial sale", async () => {
    const seed = await seedDealer("f32");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);
    await releaseVehicle(seed, quoteId, v1);
    expect((await rootsOn(seed, v1))[0].status, "precondition: v1 left the deal").toBe("RELEASED");

    // completeFromQuote enumerates EVERY vehicleItem (sales.ts:419), and the
    // quote still lists v1. The commitment outcome must be defined, not left to
    // whichever unrelated guard happens to fire first.
    await expect(
      completeQuote(seed, quoteId),
      "the deal no longer holds v1, so completing the quote as written must refuse OUTRIGHT"
    ).rejects.toThrow();

    expect(await salesCount(seed), "and NEITHER car is sold — no partial completion").toBe(0);
    expect((await rootsOn(seed, v2))[0].status, "v2's root is untouched by the refusal").toBe("OPEN");
    expect((await rootsOn(seed, v1))[0].status, "and v1 stays released").toBe("RELEASED");
  });

  test("F.33 a rejection that releases BOTH a finance and a reservation basis at once still releases the root", async () => {
    const seed = await seedDealer("f33");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA);
    const quoteId = await financedQuoteFor(seed, seed.customerA, [v]);
    const applicationId = await seed.asUser.mutation(api.applications.createFromQuote, {
      orgId: seed.orgId,
      quoteId,
      adoptReservationId: reservationId,
    });

    // releaseHoldForApplicationQuote (depositHelpers.ts:727) releases the quote's
    // deposit holds AND same-customer reservations in ONE call. The predicate
    // must be evaluated AFTER those internal releases, or it reads a reservation
    // this very mutation just retired and keeps the root open forever.
    await rejectApplication(seed, applicationId);

    expect(
      (await seed.t.run((ctx) => ctx.db.get(reservationId)))?.status,
      "the rejection released the reservation too"
    ).toBe("RELEASED");
    expect(
      (await rootsOn(seed, v))[0].status,
      "so NOTHING holds the car, and a predicate evaluated too early would miss it"
    ).toBe("RELEASED");
  });

  test("F.37 voiding a MULTI-VEHICLE deposit frees EVERY car it held", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED. Dropping the `depositVehicleHolds`
    // scan from `vehiclesHeldByDeposit` — leaving only the deposit row's own
    // `vehicleId` — passed the whole suite, so nothing here exercised the
    // release door with more than one car behind it.
    //
    // It is the same shape as the defect that once counted a multi-vehicle
    // deposit as 0 against its ceiling: the single-car path stays correct
    // while every additional car is silently invisible. Here the cost is a
    // root left OPEN forever on a car no door will revisit.
    const seed = await seedDealer("f37");
    const v1 = await vehicle(seed);
    const v2 = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v1, v2]);
    const depositId = await depositOn(seed, quoteId, 6_000);
    await allocate(seed, quoteId, [
      { vehicleId: v1, amount: 3_000 },
      { vehicleId: v2, amount: 3_000 },
    ]);
    expect(
      [(await rootsOn(seed, v1))[0].status, (await rootsOn(seed, v2))[0].status],
      "precondition: both cars are held"
    ).toEqual(["OPEN", "OPEN"]);

    // D3 rather than D1: a FULLY ALLOCATED deposit cannot be refunded at all
    // ("allocated to a vehicle still on the deal"), so the refund door cannot
    // reach a multi-car deposit and only voiding can.
    await voidDeposit(seed, depositId as Id<"deposits">);

    expectTerminalRoot((await rootsOn(seed, v1))[0], {
      status: "RELEASED",
      door: "D3 void, first car",
    });
    expectTerminalRoot((await rootsOn(seed, v2))[0], {
      status: "RELEASED",
      door: "D3 void, SECOND car — the one a deposit-row-only reading misses",
    });
  });

  test("F.38 two OPEN roots on one car REFUSE finalization rather than picking one", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED. Replacing the AMBIGUOUS refusal with
    // `return ownership.roots[0]` passed the whole suite.
    //
    // Two OPEN roots is one car promised to two deals. Choosing between them
    // would hand the car to whichever sorted first AND launder the corruption
    // into a terminal state, destroying the evidence that anything was ever
    // wrong. Refusing loudly is the only safe answer, and it must fail CLOSED:
    // the money operation that triggered it does not proceed either.
    //
    // The state is corrupt by construction — no writer produces it, which is
    // the whole reason the branch exists. Same idiom as Phase 1's foreign-root
    // contract.
    const seed = await seedDealer("f38");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    const depositId = await depositOn(seed, quoteId, 5_000);
    const real = (await rootsOn(seed, v))[0];

    await seed.t.run((ctx) =>
      ctx.db.insert("commitmentRoots", {
        orgId: seed.orgId,
        vehicleId: v,
        customerId: seed.customerB,
        status: "OPEN" as const,
        openedAt: Date.now(),
        openedBy: seed.userId,
      })
    );

    await expect(
      releaseDeposit(seed, depositId as Id<"deposits">, "REFUNDED"),
      "finalization refuses to choose between two open deals"
    ).rejects.toThrow(COMMITMENT_MESSAGES.ambiguousOwnership);

    expect(
      (await rootsOn(seed, v)).map((r) => r.status).sort(),
      "and NEITHER root was terminalized — the corruption is preserved for a human"
    ).toEqual(["OPEN", "OPEN"]);
    expect(
      await seed.t.run((ctx) => ctx.db.get(real._id)),
      "the real deal's root is byte-identical"
    ).toEqual(real);
  });

  test("F.35 an ACTIVE reservation PAST ITS EXPIRY does not hold the car", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED. Replacing `reservationIsLive(...)`
    // with `reservation.status === "ACTIVE"` inside `hasLiveCommitmentBasis`
    // passed the entire suite, so nothing here distinguished "live" from
    // "not yet swept".
    //
    // It is the same defect the acquisition side already refuses by name: an
    // ACTIVE row past `expiresAt` is merely UNSWEPT. The sweep runs on a cron
    // and takes a bounded page, so a backlog stretches that window well past
    // the schedule — and for the whole of it, a status-only reading would keep
    // a car locked to a deal that has expired.
    //
    // A DEPOSIT adopts the reservation, so both bases sit on ONE root and
    // ending the deposit leaves exactly the question this contract is about.
    //
    // NOT the F.24 shape: `cancelApplication` runs the COMPOUND release, which
    // retires the adopted reservation as well — the fixture would then prove
    // only that a RELEASED reservation does not hold a car, which is trivially
    // true and says nothing whatever about expiry.
    const seed = await seedDealer("f35");
    const v = await vehicle(seed);

    const realNow = Date.now();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(realNow);
    try {
      const reservationId = await reserve(seed, v, seed.customerA, {
        expiresAt: realNow + 60_000,
      });
      const quoteId = await quoteFor(seed, seed.customerA, [v]);
      const depositId = await seed.asUser.mutation(api.deposits.create, { method: "CASH", idempotencyKey: crypto.randomUUID(),
        orgId: seed.orgId,
        quoteId,
        amount: 5_000,
        adoptReservationId: reservationId,
      });
      expect((await rootsOn(seed, v))[0].status, "precondition: one OPEN root").toBe("OPEN");

      // The reservation lapses. NOTHING sweeps it — no cron runs in this test.
      vi.setSystemTime(realNow + 5 * 60_000);

      // The deposit basis ends. The only question left is whether the lapsed
      // reservation still holds the car.
      await releaseDeposit(seed, depositId as Id<"deposits">, "REFUNDED");

      expect(
        (await seed.t.run((ctx) => ctx.db.get(reservationId)))?.status,
        "precondition: the row was never swept — it is still literally ACTIVE"
      ).toBe("ACTIVE");

      expect(
        (await rootsOn(seed, v))[0].status,
        "an expired-but-unswept reservation is not a live basis, so the car is free"
      ).toBe("RELEASED");
    } finally {
      vi.useRealTimers();
    }
  });

  test("F.36 a release door running AFTER the sale does not rewrite the CONSUMED root", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED, and this is the reachable form of
    // "terminal replay rewrites metadata".
    //
    // Terminal roots are invisible to `resolveOwnership`, so every finalization
    // door is a no-op once the deal has ended. That is the ONLY thing standing
    // between a post-sale release — a reservation tidied up after the car was
    // sold — and a CONSUMED root being overwritten as RELEASED with its
    // `consumedBySaleId` destroyed. Phase 3 navigates from a cancelled sale
    // back to its deal through exactly that stamp.
    const seed = await seedDealer("f36");
    const v = await vehicle(seed);
    const reservationId = await reserve(seed, v, seed.customerA);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    // The deal adopts the reservation, so the quote genuinely owns the root it
    // is about to complete against. Without this the sale is refused by the
    // ACQUISITION boundary and the contract never reaches its subject.
    await seed.asUser.mutation(api.deposits.create, { method: "CASH", idempotencyKey: crypto.randomUUID(),
      orgId: seed.orgId,
      quoteId,
      amount: 5_000,
      adoptReservationId: reservationId,
    });
    const saleId = await completeQuoteOne(seed, quoteId);

    const consumed = (await rootsOn(seed, v))[0];
    expectTerminalRoot(consumed, {
      status: "CONSUMED",
      saleId: String(saleId),
      door: "precondition",
    });

    // The reservation is tidied up afterwards, which every dealership does.
    // If sale completion already retired it, the door refuses and the contract
    // is about the state the root is in either way — so the refusal is
    // tolerated and the root is what is asserted.
    await releaseReservation(seed, reservationId).catch(() => undefined);

    expect(
      await seed.t.run((ctx) => ctx.db.get(consumed._id)),
      "the sold deal is a closed fact — a later release changes NOTHING about it"
    ).toEqual(consumed);
  });

  test("F.39 a DRAFT on a rival-held car is allowed; COMPLETING it is not", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED. Passing "COMPLETION" instead of
    // "DRAFT" from `createDraftSale` passed the whole suite, so nothing here
    // pinned the one distinction the new intent parameter exists to make.
    //
    // The product decision, stated so it cannot be quietly reversed: a draft
    // commits nothing and reserves nothing, so preparing paperwork for a car
    // somebody else currently holds is ordinary business — the salesperson
    // cannot know when the other deal will end. The barrier belongs at the
    // moment the sale actually completes, and not one step earlier.
    const seed = await seedDealer("f39");
    const v = await vehicle(seed);
    const heldBy = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, heldBy, 5_000);

    const rivalQuote = await quoteFor(seed, seed.customerB, [v]);
    const draftId = await createDraftFor(seed, v, seed.customerB);
    expect(draftId, "a draft is NOT gated on the commitment authority").toBeTruthy();

    await expect(
      seed.asUser.mutation(api.sales.completeDraft, { idempotencyKey: crypto.randomUUID(), orgId: seed.orgId, saleId: draftId }),
      "but completing it is"
    ).rejects.toThrow(COMMITMENT_MESSAGES.heldByAnotherDealSale);

    expect(
      (await rootsOn(seed, v))[0].status,
      "and the deal that really holds the car is untouched"
    ).toBe("OPEN");
  });

  test("F.27 cancelling a completed sale changes nothing — the root stays CONSUMED and stamped", async () => {
    const seed = await seedDealer("f27");
    const v = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [v]);
    await depositOn(seed, quoteId, 5_000);
    const saleId = await completeQuoteOne(seed, quoteId);
    const before = await claimSnapshot(seed, v);

    await cancelSale(seed, saleId);

    const root = (await rootsOn(seed, v))[0];
    expect(
      root.status,
      "cancellation is entirely Phase 3 (c15683) — Phase 2 performs ZERO canonical lifecycle work here"
    ).toBe("CONSUMED");
    expect(rootSaleStamp(root), "and the provenance stamp survives for Phase 3 to use").toBe(String(saleId));
    expect(await claimSnapshot(seed, v)).toBe(before);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PART T — THE TENANT BOUNDARY
//
// Required by owner ruling 3. Everything else in this file happens inside one
// dealership, and a single-tenant suite cannot tell a correctly scoped query
// from an unscoped one: both answer identically when there is only one tenant
// in the database.
//
// M3 adds two associations that did not exist before and that a wrong answer
// makes actively dangerous rather than merely wrong:
//
//   root  -> sale     `consumedBySaleId`, the entry point Phase 3 uses to get
//                     from a cancelled sale back to the deal it closed. A
//                     stamp naming the wrong sale sends a later reversal at
//                     somebody else's deal WITH FULL CONFIDENCE — strictly
//                     worse than no stamp at all.
//   org   -> root     the finalization access path re-verifies both `orgId`
//                     and `vehicleId` before terminalizing anything, so one
//                     dealership's door can never close another's deal.
//
// Three of these four call the authority DIRECTLY. That is the point: the
// mismatch branches are unreachable from today's public doors precisely
// because the doors pass a single consistent (orgId, vehicleId) pair — so a
// public-only test would prove the doors are consistent today and nothing at
// all about the boundary that has to stay safe when a fifth door is added.
// F.T4 supplies the public consequence.
// ══════════════════════════════════════════════════════════════════════════════

describe("P2-T the tenant boundary", () => {
  test("T.1 a sale from ANOTHER DEALERSHIP never becomes this root's provenance", async () => {
    const seed = await seedDealer("t1");
    const car = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [car]);
    await depositOn(seed, quoteId, 5_000);

    // A real, completed sale — in the other dealership, about the other
    // dealership's car. Everything about it is legitimate except its tenant.
    const other = await secondTenant(seed, "t1");
    const foreignSale = await other.asUser.mutation(api.sales.create, { idempotencyKey: crypto.randomUUID(),
      orgId: other.orgId,
      vehicleId: other.vehicleId,
      customerId: other.customerId,
      salespersonId: other.userId,
      salePrice: PRICE,
      saleDate: Date.now(),
      status: "COMPLETED" as const,
    });

    const before = (await rootsOn(seed, car))[0];
    expect(before.status, "precondition: this tenant's car is held on an OPEN root").toBe("OPEN");

    await expect(
      seed.t.run((ctx) =>
        consumeRootForSale(ctx, {
          orgId: seed.orgId,
          vehicleId: car,
          saleId: foreignSale as Id<"sales">,
          reason: "cross-tenant provenance",
          decisionNow: Date.now(),
        })
      ),
      "a foreign sale is refused as provenance, not silently ignored"
    ).rejects.toThrow(COMMITMENT_MESSAGES.saleProvenanceMismatch);

    expect(
      await seed.t.run((ctx) => ctx.db.get(before._id)),
      "and the root is exactly as it was — still OPEN, unstamped, unclosed"
    ).toEqual(before);
  });

  test("T.2 a sale about ANOTHER CAR never becomes this root's provenance", async () => {
    // Same dealership, so no tenancy check can catch this one. The association
    // that must hold is root -> sale ABOUT THIS VEHICLE, and it is the half a
    // reviewer is most likely to assume the org check already covers.
    const seed = await seedDealer("t2");
    const held = await vehicle(seed);
    const sold = await vehicle(seed);

    const heldQuote = await quoteFor(seed, seed.customerA, [held]);
    await depositOn(seed, heldQuote, 5_000);

    const soldQuote = await quoteFor(seed, seed.customerB, [sold]);
    const otherCarsSale = await completeQuoteOne(seed, soldQuote);

    const before = (await rootsOn(seed, held))[0];
    expect(before.status, "precondition: the held car is on an OPEN root").toBe("OPEN");

    await expect(
      seed.t.run((ctx) =>
        consumeRootForSale(ctx, {
          orgId: seed.orgId,
          vehicleId: held,
          saleId: otherCarsSale,
          reason: "cross-vehicle provenance",
          decisionNow: Date.now(),
        })
      ),
      "a sale about a different car is refused as provenance"
    ).rejects.toThrow(COMMITMENT_MESSAGES.saleProvenanceMismatch);

    expect(
      await seed.t.run((ctx) => ctx.db.get(before._id)),
      "and the held car's root is untouched"
    ).toEqual(before);
  });

  test("T.3 one dealership's release cannot terminalize another's root", async () => {
    // RELEASE is the door with no provenance to check — it writes no sale id,
    // so `saleProvenanceMismatch` cannot protect it. Its ONLY tenant defence is
    // that the finalization access path re-verifies the root's own `orgId`.
    const seed = await seedDealer("t3");
    const car = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [car]);
    await depositOn(seed, quoteId, 5_000);
    const other = await secondTenant(seed, "t3");

    const before = (await rootsOn(seed, car))[0];
    expect(before.status, "precondition: held on an OPEN root").toBe("OPEN");

    // Not a refusal — a NO-OP. The foreign tenant simply has no root on this
    // car, and inventing an error for a question about a car it cannot see
    // would leak that the car exists.
    await seed.t.run((ctx) =>
      releaseRootIfNoLiveBasis(ctx, {
        orgId: other.orgId,
        vehicleId: car,
        reason: "foreign release attempt",
        decisionNow: Date.now(),
      })
    );

    expect(
      await seed.t.run((ctx) => ctx.db.get(before._id)),
      "the other dealership's deal is still open and unclosed"
    ).toEqual(before);
  });

  test("T.5 a sale naming THIS car but owned by ANOTHER DEALERSHIP is refused", async () => {
    // WRITTEN BECAUSE A MUTANT SURVIVED. T.1 removes the org half of the
    // provenance conjunct and still passes, because its foreign sale is also
    // about a foreign CAR — so the vehicle half catches it and the org half is
    // never the reason. Each conjunct has to be mutated separately, and each
    // one needs a fixture that ONLY it refuses.
    //
    // The state below is corrupt by construction: no product writer creates a
    // sale in one dealership about another dealership's vehicle, which is
    // precisely why the guard exists and why the fixture has to be built
    // directly. The same reasoning Phase 1 uses for its foreign-root contract.
    const seed = await seedDealer("t5");
    const car = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [car]);
    await depositOn(seed, quoteId, 5_000);
    const other = await secondTenant(seed, "t5");

    const corruptSale = await seed.t.run((ctx) =>
      ctx.db.insert("sales", {
        orgId: other.orgId,
        vehicleId: car,
        customerId: other.customerId,
        salespersonId: other.userId,
        salePrice: PRICE,
        saleDate: Date.now(),
        status: "COMPLETED" as const,
      })
    );

    const before = (await rootsOn(seed, car))[0];
    expect(before.status, "precondition: held on an OPEN root").toBe("OPEN");

    await expect(
      seed.t.run((ctx) =>
        consumeRootForSale(ctx, {
          orgId: seed.orgId,
          vehicleId: car,
          saleId: corruptSale,
          reason: "right car, wrong dealership",
          decisionNow: Date.now(),
        })
      ),
      "the vehicle matches, so ONLY the org check can refuse this"
    ).rejects.toThrow(COMMITMENT_MESSAGES.saleProvenanceMismatch);

    expect(
      await seed.t.run((ctx) => ctx.db.get(before._id)),
      "and the root is untouched"
    ).toEqual(before);
  });

  test("T.4 PUBLIC PATH — a foreign completion refuses and closes nothing", async () => {
    // The consequence path. A refused sale must leave the commitment exactly
    // as it found it: a door that terminalized a root and THEN refused would
    // free somebody else's car as a side effect of an error.
    const seed = await seedDealer("t4");
    const car = await vehicle(seed);
    const quoteId = await quoteFor(seed, seed.customerA, [car]);
    await depositOn(seed, quoteId, 5_000);
    const other = await secondTenant(seed, "t4");

    const before = (await rootsOn(seed, car))[0];
    const claimsBefore = await claimSnapshot(seed, car);

    // (a) A fully authorized user of the OTHER dealership, naming this
    //     dealership's car on their own org. This is the dangerous shape: the
    //     actor is legitimate and only the vehicle is not theirs.
    await expect(
      other.asUser.mutation(api.sales.create, { idempotencyKey: crypto.randomUUID(),
        orgId: other.orgId,
        vehicleId: car,
        customerId: other.customerId,
        salespersonId: other.userId,
        salePrice: PRICE,
        saleDate: Date.now(),
        status: "COMPLETED" as const,
      }),
      "another dealership cannot sell this dealership's car"
    ).rejects.toThrow();

    // (b) The same actor reaching into THIS org directly.
    await expect(
      other.asUser.mutation(api.sales.create, { idempotencyKey: crypto.randomUUID(),
        orgId: seed.orgId,
        vehicleId: car,
        customerId: seed.customerA,
        salespersonId: seed.userId,
        salePrice: PRICE,
        saleDate: Date.now(),
        status: "COMPLETED" as const,
      }),
      "and cannot act inside this dealership either"
    ).rejects.toThrow();

    expect(
      await seed.t.run((ctx) => ctx.db.get(before._id)),
      "the root is untouched by either refusal — not consumed, not stamped, not closed"
    ).toEqual(before);
    expect(await claimSnapshot(seed, car), "and no claim was written").toBe(claimsBefore);
    expect(
      Object.prototype.hasOwnProperty.call(await salesByVehicle(seed), String(car)),
      "and no sale exists for the car"
    ).toBe(false);
  });
});

/**
 * ══════════════════════════════════════════════════════════════════════════════
 * COVERAGE MAP — owner remediation list (c15683) -> contract
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *  1. enumerate every release door               -> file header D1-D9; G.6a-G.6g
 *  2. single-car deposits.release refund+forfeit -> G.6a, G.6b, F.14, F.15
 *     and voidDeposit                            -> G.6c, F.16
 *  3. releaseReservation                         -> G.6d, F.17, F.24
 *  4. REJECTED and cancelApplication             -> G.6e, G.6f, G.8, F.18, F.19, F.25
 *  5. real financed finalizeDeal fixture         -> financedSale(); F.8d, F.13
 *  6. negative ownership on every completion door-> F.3, F.4, F.9a-F.9e
 *  7. full claim snapshots, not censuses         -> claimSnapshot(); F.1, F.12, F.13, F.26, F.27
 *  8. complete the rival sale after a RELEASED   -> F.21
 *  9. 60+ claims by real acquisition             -> G.13, F.12
 * 10. root by_consumed_sale / one-sale-one-root  -> F.10 (index requirement stated there)
 * 11. reservation-origin coverage                -> G.11, F.17, F.24
 *
 * Product ruling c15683 -> contract
 *   evidence-scoped release keeps root OPEN      -> F.23, F.24 (both carry through
 *                                                   to the release, so neither is
 *                                                   satisfied by today's behaviour)
 *   liveness is the HOLD, not the row            -> F.25
 *   explicit vehicle release is stricter         -> F.26, which also proves the
 *                                                   remedy is reachable
 *   REJECTED / CANCELLED stop holding the car    -> G.9, F.18, F.19
 *
 * Written because a MUTANT SURVIVED (each names the function it covers)
 *   hasLiveCommitmentBasis, RESERVATION arm      -> F.35 expiry vs status
 *   releaseRootIfNoLiveBasis, root lookup        -> F.36 terminal replay
 *   vehiclesHeldByDeposit                        -> F.37 multi-car release
 *   openRootForFinalization, AMBIGUOUS arm       -> F.38 refuse, fail closed
 *   prepareSaleCompletion intent, DRAFT side     -> F.39
 *   consumeRootForSale, ORG conjunct             -> T.5
 *
 * Owner ruling 3 -> contract
 *   wrong-ORG sale as root provenance            -> T.1
 *   wrong-VEHICLE sale as root provenance        -> T.2 (the half an org check
 *                                                   does not cover)
 *   wrong-org root association on RELEASE        -> T.3 (release writes no sale
 *                                                   id, so provenance cannot
 *                                                   defend it)
 *   one public consequence path                  -> T.4
 *   wrong-ORG sale about THIS car                -> T.5 (isolates the org
 *                                                   conjunct, which T.1
 *                                                   cannot)
 *
 * DECLARED GAPS, so their absence is a decision and not an oversight:
 *   - Concurrency is unspecified. Convex mutations are serializable, so it is
 *     low by construction rather than merely unexamined. CROSS-TENANT
 *     isolation is no longer a gap — see PART T, added under owner ruling 3.
 *   - Trade-in origins are unspecified; they create no commitment evidence.
 *   - PRE-EXISTING OPEN ROOTS. Phase-1 acquisition is already live on this
 *     branch, so any deal that completed or was abandoned BEFORE M3's write
 *     path exists keeps an OPEN root that no door will ever revisit. M3 closes
 *     the forward path only; draining the backlog is SCRUM-201 cutover work and
 *     needs its own migration.
 *   - PART X holds every contract the M3 commit must DELETE. See that block.
 *   - COMPOUND CONTRACTS. F.9e, F.21, F.22, F.32 and F.34 assert a second-order
 *     outcome whose PRECONDITION is itself a Part-B requirement — a released or
 *     consumed root has to exist before the thing they test can be reached, and
 *     no door produces one today. So against a PARTIAL M3 they go red at the
 *     precondition rather than at their own target assertion. That is inherent
 *     to testing an emergent outcome, not an oversight: M3 ships F.14-F.20
 *     together with these, and the precondition lines say "precondition" so the
 *     distinction is visible in the failure output.
 */
