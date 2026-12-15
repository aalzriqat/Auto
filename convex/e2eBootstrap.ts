/**
 * SCRUM-143 — deterministic QA bootstrap for a FRESH Convex preview deployment.
 *
 * ## The failure this replaces
 *
 * Every Playwright run claims a brand-new Convex preview deployment, whose
 * database is completely empty: no `organizations`, no `roles`, no
 * `memberships`, and no `users` (the Clerk -> Convex webhook points at one
 * fixed URL and never reaches an ephemeral preview). So both auth-setup
 * fixtures signed in successfully and then landed on the orgless "How will you
 * be using AutoFlow?" choice screen. Measured at `90d5f03fe`, run
 * `33933915963`: **22 tests discovered, 2 auth-setup tests failed, 20 product
 * specs did not run.**
 *
 * The suite was right to refuse. Letting a fixture click through the wizard
 * would create a second, empty dealership and produce a green suite that
 * proved nothing — and it could not give the approver a seat in the first
 * dealership at all, which is exactly the separation-of-duties path the
 * financed-deal specs exist to cover.
 *
 * ## What this module is, and what stops it being an admin bypass
 *
 * Both entry points are `internalMutation`s: they are unreachable from any
 * client, and callable only by something already holding an admin/deploy key
 * for the deployment. That bounds *privilege*. What it does not bound is
 * *operator error* — pointing a seed at production instead of a preview — so
 * there are four independent controls, and every one of them has to hold:
 *
 * 1. **The CI path cannot carry it to production.** `markPreviewDeployment` is
 *    invoked through the deploy command's `--preview-run` hook, which the CLI
 *    reaches only on the preview branch of its deploy path and only for a
 *    NEWLY-CLAIMED preview deployment. A production deploy ignores the flag
 *    outright, so *the workflow* never mints the marker anywhere else.
 * 2. **The seed refuses without that marker.** `bootstrapE2EOrganization`
 *    reads the marker row before it writes anything. No marker, no writes.
 * 3. **The marker refuses a deployment that looks real.**
 *    `markPreviewDeployment` fails closed if the deployment holds any
 *    organization, membership or user, OR if it carries deployment
 *    environment variables that only a configured production/dev deployment
 *    has. See `assertDeploymentLooksDisposable` for what that does and does
 *    not prove.
 * 4. **The marker vouches for exactly one deployment.** It records
 *    `CONVEX_CLOUD_URL` at minting time, requires that variable to exist, and
 *    both entry points re-check it against the URL the browser will drive, so
 *    a marker carried in by a snapshot import cannot authorize the deployment
 *    it landed on and a command aimed at one preview cannot seed another.
 * 5. **The deployment declares its own class, and the declaration is re-read
 *    every time.** A Convex project Default Environment Variable scoped to
 *    PREVIEW ONLY carries `AUTOFLOW_DEPLOYMENT_CLASS=preview`. Every boundary
 *    that mints or honours the marker requires exactly that value, read from
 *    the deployment's CURRENT environment rather than from marker history —
 *    so a marker minted while the declaration held stops being sufficient the
 *    moment the declaration is gone. See `assertPreviewDeploymentClass`.
 *
 * ## ⚠️ WHAT EACH CONTROL PROVES — READ THIS BEFORE TRUSTING IT
 *
 * Convex exposes **no deployment-type signal of its own** to a running
 * function. There is `CONVEX_CLOUD_URL` and `CONVEX_SITE_URL`, and both are
 * opaque hostnames — probed by name on real previews, see
 * `DEPLOYMENT_SIGNAL_CANDIDATES`. So controls 3 and 4 alone establish only
 * this, and the difference matters:
 *
 *   > this deployment holds no tenant rows, is not configured like a real
 *   > deployment, and is the one the caller aimed at.
 *
 * A **production deployment that had been emptied and stripped of its
 * integration secrets** satisfies every word of that. Not hypothetical for this
 * repository — SCRUM-231 plans exactly such a wipe — and both adversarial
 * reviewers on PR #278 reached it independently.
 *
 * **Control 5 narrows that sharply** — it is the only POSITIVE evidence of
 * deployment type this module has, it lives in project settings scoped to
 * Preview rather than in the database, this workflow never supplies it, and no
 * wipe restores it. Provisioned by the owner under SCRUM-143 c17727 / c17730.
 *
 * ⚠️ IT DOES NOT *CLOSE* THE RESIDUAL, AND AN EARLIER VERSION OF THIS COMMENT
 * SAID IT DID. What the variable actually proves is:
 *
 *   > this deployment was CREATED as a preview, and its label has not been
 *   > changed since.
 *
 * Not "this deployment is a preview NOW". Convex's own documentation closes off
 * both ends of that gap. Project default environment variables "will be used
 * when creating a new deployment, and will have no effect on existing
 * deployments (they are not kept in sync)" — so the label is a COPY taken at
 * creation, never a live signal. And the `deployment:updateType` permission
 * "lets the holder change a deployment's type", which the docs themselves flag
 * as a privilege-escalation risk, explicitly including promoting a
 * non-production deployment to `type=prod`. A promoted preview therefore keeps
 * its database, its URL, its marker AND its `preview` label, and every control
 * in this file passes on it.
 *
 * ⚠️ THAT RESIDUAL IS PRE-EXISTING, NOT CREATED BY CONTROL 5. Before this check
 * existed, a promoted preview carrying its marker and its recorded URL already
 * passed `requireMarker` outright — the marker survives promotion, the URL
 * survives promotion, and a promoted preview carries none of
 * `REAL_DEPLOYMENT_ENV_MARKERS`. Control 5 adds a NECESSARY condition; it
 * cannot manufacture authorization that was not already there. Codex found the
 * gap on PR #278 (SCRUM-143-DEPLOY-1); the finding is correct and its
 * "introduced by this diff" classification is not.
 *
 * Closing it needs one of two things this module cannot supply for itself: an
 * immutable platform-provided CURRENT-type signal, which Convex does not
 * expose, or keeping this module out of the production bundle entirely. Both
 * are tracked as follow-up rather than papered over here. Until one exists, the
 * rule that actually binds is operational, and it is short:
 * **NEVER PROMOTE A DEPLOYMENT THIS MODULE HAS MARKED OR SEEDED.**
 *
 * ⚠️ THE ACCURATE BOUNDARY — BECAUSE THE FIRST VERSION OF THIS SENTENCE
 * OVERCLAIMED. It read "a variable no caller can supply", and that is false:
 * `convex env set --preview-name` is valid with a PREVIEW deploy key, so a
 * holder of that key can set this on a preview. What is true, and is all the
 * control needs, is narrower on both sides: **CI never supplies it** — and
 * must never be changed to, because a CI-manufactured class is caller-supplied
 * and destroys the independence this control exists for — and **a caller
 * without deployment-admin authority for a deployment cannot set it there.**
 * On production that authority is a production key, at which point every other
 * control in this file is moot as well.
 *
 * ⚠️ THE REMAINING RESIDUAL IS THE SCOPE OF THAT SETTING — AND IT IS NOW A
 * MISCONFIGURATION RATHER THAN A COINCIDENCE. Were `AUTOFLOW_DEPLOYMENT_CLASS`
 * ever set to `preview` on the production or dev deployment, control 5 would
 * pass there. Control 3 would still refuse, because a real deployment carries
 * `REAL_DEPLOYMENT_ENV_MARKERS`. The two are complementary by construction: 5
 * is a positive assertion that can be wrongly GRANTED, 3 is a negative
 * heuristic that cannot be wrongly withdrawn without deconfiguring the
 * deployment first. Both must hold, at every boundary, on every call.
 * **Never set this variable outside Preview scope.**
 *
 * And on the caller's side, `scripts/e2ePreviewBootstrap.mjs` refuses to
 * invoke either function unless `CONVEX_DEPLOY_KEY` is a *preview* deploy key
 * and an explicit `--preview-name` is supplied — because the CLI's own default
 * for an unspecified target resolves to the project's personal DEV deployment,
 * which this must never touch.
 *
 * ## What it seeds, and what it deliberately does not
 *
 * One organization, the product's own default roles, one membership per
 * configured Clerk identity, and the org-level baseline the app needs to
 * render at all (settings, lead sources, pipeline stages). Nothing else.
 * Vehicles, customers, leads, deals and money stay where they belong — in the
 * specs that create them through the interface. A large opaque seed database
 * is how an E2E suite starts proving that fixtures exist rather than that the
 * product works.
 */
import { v, ConvexError, convexToJson } from "convex/values";
import { internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { createOrganizationWithDefaultRoles } from "./organizations";
import { DEFAULT_LEAD_SOURCES } from "./orgLeadSources";
import { DEFAULT_STAGES } from "./orgPipelineStages";
import { DEFAULT_SETTINGS } from "./orgSettings";
import { DEFAULT_ROLE_TEMPLATES, PERMISSIONS, SYSTEM_OWNER_ROLE_NAME } from "./utils/permissions";
import { DEFAULT_CHART } from "./utils/defaultChart";
import { toPublicOrgSettings } from "./utils/orgSettingsProjection";
import { canonicalCurrency } from "./utils/manualJournalSnapshot";
import { resolveManualJournalDefaultCurrency } from "./utils/manualJournalValidation";
import { requireOwnedRow } from "./utils/tenancy";
import { beginResetGenerationPatch, orgResetState } from "./utils/orgResetGeneration";
import { OPENING_CLEANUP_PAGE_BYTES, OPENING_CLEANUP_PAGE_ROWS } from "./utils/openingResetCleanup";

/** Prefix on every error this module throws, so a CI log names the subsystem. */
const ERR = "E2E_BOOTSTRAP";

const cleanupFixtureIdentity = {
  primaryClerkUserId: v.string(), approverClerkUserId: v.string(), expectedCloudUrl: v.string(),
};
type CleanupFixtureScope = {
  orgId: Id<"organizations">; knownOrgIds: Id<"organizations">[];
  primaryClerkUserId: string; approverClerkUserId: string; expectedCloudUrl: string;
  deletionRequestId?: Id<"organizationDeletionRequests">;
};

/** Secondary rehearsal orgs are explicit; baseline describeSeat remains single-org only. */
async function requireCleanupFixtureScope(ctx: QueryCtx | MutationCtx, args: CleanupFixtureScope) {
  checkDeploymentIdentity(requireNonBlank(args.expectedCloudUrl, "expectedCloudUrl"));
  const marker = await requireMarker(ctx);
  if (!marker.orgId || !marker.bootstrappedAt || args.orgId === marker.orgId || args.knownOrgIds.length > 12) {
    throw new ConvexError(`${ERR}: invalid cleanup fixture scope.`);
  }
  const known = new Set(args.knownOrgIds);
  if (known.size !== args.knownOrgIds.length || !known.has(marker.orgId) || !known.has(args.orgId)) {
    throw new ConvexError(`${ERR}: cleanup membership inventory is incomplete.`);
  }
  const primary = await findUserByClerkId(ctx, args.primaryClerkUserId);
  const approver = await findUserByClerkId(ctx, args.approverClerkUserId);
  if (!primary || !approver || primary._id === approver._id || primary.disabled || approver.disabled) {
    throw new ConvexError(`${ERR}: cleanup requires the two active QA identities.`);
  }
  await requireCleanupMemberships(ctx, primary._id, marker.orgId, known, true);
  await requireCleanupMemberships(ctx, approver._id, marker.orgId, known, false);
  const org = await ctx.db.get(args.orgId);
  const request = args.deletionRequestId
    ? await requireOwnedRow(ctx, args.orgId, "organizationDeletionRequests", args.deletionRequestId) : null;
  if (request && (request.requestedBy !== primary._id || !request.orgName.startsWith("QA TEST cleanup "))) {
    throw new ConvexError(`${ERR}: cleanup deletion fixture belongs to another actor.`);
  }
  if (!org) {
    if (request?.status !== "COMPLETED") throw new ConvexError(`${ERR}: cleanup organization is missing.`);
    return { org, primary, approver, request };
  }
  if (!org.name.startsWith("QA TEST cleanup ") || org.createdAt < marker.bootstrappedAt) {
    throw new ConvexError(`${ERR}: cleanup requires a newly created QA fixture.`);
  }
  if (!request) {
    await requireCleanupOrgSeats(ctx, org._id, primary._id, approver._id);
  } else if (org.deletionRequestId !== request._id || !org.suspended) {
    throw new ConvexError(`${ERR}: cleanup deletion ownership is unavailable.`);
  }
  return { org, primary, approver, request };
}

async function requireCleanupOrgSeats(ctx: QueryCtx | MutationCtx, orgId: Id<"organizations">,
  primaryId: Id<"users">, approverId: Id<"users">) {
  const seats = await ctx.db.query("memberships").withIndex("by_org", q => q.eq("orgId", orgId)).take(3);
  if (seats.length !== 2 || !seats.some(seat => seat.userId === primaryId) || !seats.some(seat => seat.userId === approverId)) {
    throw new ConvexError(`${ERR}: cleanup fixture seats are not exact.`);
  }
  const owner = seats.find(seat => seat.userId === primaryId);
  const role = owner ? await ctx.db.get(owner.roleId) : null;
  if (!role?.isSystemOwnerRole || role.orgId !== orgId) throw new ConvexError(`${ERR}: cleanup fixture owner is unavailable.`);
  const finance = seats.find(seat => seat.userId === approverId);
  const financeRole = finance ? await ctx.db.get(finance.roleId) : null;
  if (financeRole?.name !== "SENIOR_ACCOUNTANT" || financeRole.orgId !== orgId) throw new ConvexError(`${ERR}: cleanup fixture finance seat is unavailable.`);
}

async function cleanupFixtureDrafts(ctx: QueryCtx | MutationCtx, orgId: Id<"organizations">) {
  const drafts = await ctx.db.query("openingBalanceDrafts").withIndex("by_org", q => q.eq("orgId", orgId)).take(103);
  if (drafts.length > 102) throw new ConvexError(`${ERR}: cleanup fixture history exceeds its bound.`);
  return drafts;
}

async function requireAuthenticCleanupOpening(ctx: MutationCtx, orgId: Id<"organizations">, primaryId: Id<"users">) {
  const drafts = await cleanupFixtureDrafts(ctx, orgId);
  const posted = drafts.filter(draft => draft.status === "POSTED");
  if (drafts.length !== 102 || posted.length !== 1 || drafts.slice(0, 101).some(draft => draft.status !== "REJECTED") || posted[0]._id !== drafts[101]._id || posted[0].createdBy !== primaryId) {
    throw new ConvexError(`${ERR}: cleanup requires a late authentic opening after 101 rejected headers.`);
  }
  const journal = posted[0].journalEntryId ? await requireOwnedRow(ctx, orgId, "journalEntries", posted[0].journalEntryId) : null;
  if (journal?.status !== "POSTED" || journal.category !== "OPENING_BALANCE") throw new ConvexError(`${ERR}: cleanup opening journal is unavailable.`);
  const commission = await ctx.db.query("openingCommissionLiabilities").withIndex("by_org", q => q.eq("orgId", orgId)).take(2);
  const recovery = await ctx.db.query("supplierCostRecoveries").withIndex("by_org", q => q.eq("orgId", orgId)).take(2);
  if (commission.length !== 1 || recovery.length !== 1 || recovery[0].origin !== "OPENING" || commission[0].openingDraftId !== posted[0]._id || recovery[0].openingBalanceDraftId !== posted[0]._id) {
    throw new ConvexError(`${ERR}: cleanup native sources are unavailable.`);
  }
  const results = posted[0].allocationResults ?? [];
  if (commission[0].amountMinor !== 50000 || commission[0].paidMinor !== 0 || recovery[0].amountDueMinor !== 100000 || recovery[0].amountRecoveredMinor !== 0 ||
      !results.some(result => result.kind === "EMPLOYEE_COMMISSION" && result.openingCommissionLiabilityId === commission[0]._id) ||
      !results.some(result => result.kind === "SUPPLIER_RECOVERABLE" && result.recoveryId === recovery[0]._id)) {
    throw new ConvexError(`${ERR}: cleanup native opening source identity or amount changed.`);
  }
  return drafts;
}

/**
 * Memo length of an enlarged rejected header (SCRUM-892). Every row is the same size, so any OPENING_CLEANUP_PAGE_ROWS-row
 * window, wherever the scan cursor sits, exceeds OPENING_CLEANUP_PAGE_BYTES with a 10 percent margin. Convex bills database
 * I/O per byte and every observation and reset call re-reads these rows, so do not enlarge beyond what the cap needs.
 */
const CLEANUP_FIXTURE_LARGE_MEMO = "x".repeat(Math.ceil((OPENING_CLEANUP_PAGE_BYTES / OPENING_CLEANUP_PAGE_ROWS) * 1.1));

/** Fixed historical preconditions only; never a general database editing surface. */
export const prepareOpeningCleanupFixture = internalMutation({
  args: { orgId: v.id("organizations"), knownOrgIds: v.array(v.id("organizations")),
    deletionRequestId: v.optional(v.id("organizationDeletionRequests")), ...cleanupFixtureIdentity,
    stage: v.union(v.literal("SEED_HISTORY"), v.literal("BEGIN_RESET"), v.literal("BEGIN_DELETION"), v.literal("ENLARGE_REFERENCE")), large: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { org, primary } = await requireCleanupFixtureScope(ctx, args);
    if (!org) throw new ConvexError(`${ERR}: cleanup fixture was already removed.`);
    if (args.stage === "SEED_HISTORY") {
      if ((await cleanupFixtureDrafts(ctx, org._id)).length || org.deletionRequestId || orgResetState(org).inProgress) throw new ConvexError(`${ERR}: cleanup fixture cannot be reused.`);
      for (let index = 0; index < 101; index += 1) await ctx.db.insert("openingBalanceDrafts", {
        orgId: org._id, status: "REJECTED", lines: [], asOfDate: Date.now(), createdBy: primary._id, createdAt: Date.now(),
        memo: args.large ? CLEANUP_FIXTURE_LARGE_MEMO : "Synthetic retained rejected header",
      });
      return { seededRejectedHeaders: 101 };
    }
    const drafts = await requireAuthenticCleanupOpening(ctx, org._id, primary._id);
    if (args.stage === "ENLARGE_REFERENCE") {
      if (!org.suspended || !orgResetState(org).inProgress || !org.openingCleanupReferenceScan || org.openingCleanupReferenceScan.complete || org.openingCleanupPayableScan?.complete !== true) throw new ConvexError(`${ERR}: cleanup reference scan is not ready.`);
      for (const draft of drafts.filter(draft => draft.status === "REJECTED")) await ctx.db.patch(draft._id, { memo: CLEANUP_FIXTURE_LARGE_MEMO });
      return { enlargedRejectedHeaders: 101 };
    }
    if (org.deletionRequestId || orgResetState(org).inProgress) throw new ConvexError(`${ERR}: cleanup fixture already has a lifecycle owner.`);
    // Historical adverse reference, using only the native source IDs just verified above.
    await ctx.db.patch(drafts[0]._id, { allocationResults: drafts[101].allocationResults });
    if (args.stage === "BEGIN_RESET") {
      await ctx.db.patch(org._id, { ...beginResetGenerationPatch(org), suspended: true });
      return { historicalResetPrepared: true };
    }
    const requestId = await ctx.db.insert("organizationDeletionRequests", { orgId: org._id, orgName: org.name,
      requestedBy: primary._id, requestedAt: Date.now(), status: "RUNNING", startedAt: Date.now(), currentStepIndex: 0, deletedCounts: {} });
    await ctx.db.patch(org._id, { suspended: true, deletionRequestedAt: Date.now(), deletionRequestId: requestId });
    return { requestId, admission: "SYNTHETIC_HISTORICAL_RUNNING_REQUEST" };
  },
});

/** Bounded snapshots omit volume padding and never probe a different pagination invocation. */
export const observeOpeningCleanupFixture = internalQuery({
  args: { orgId: v.id("organizations"), knownOrgIds: v.array(v.id("organizations")),
    deletionRequestId: v.optional(v.id("organizationDeletionRequests")), ...cleanupFixtureIdentity },
  handler: async (ctx, args) => {
    const { org, request } = await requireCleanupFixtureScope(ctx, args);
    const drafts = await cleanupFixtureDrafts(ctx, args.orgId);
    const commissions = await ctx.db.query("openingCommissionLiabilities").withIndex("by_org", q => q.eq("orgId", args.orgId)).take(2);
    const recoveries = await ctx.db.query("supplierCostRecoveries").withIndex("by_org", q => q.eq("orgId", args.orgId)).take(2);
    if (commissions.length > 1 || recoveries.length > 1) throw new ConvexError(`${ERR}: cleanup source inventory exceeds its bound.`);
    return { org: org ? { resetGeneration: org.financialResetGeneration, completedGeneration: org.financialResetCompletedGeneration,
      payableScan: org.openingCleanupPayableScan, referenceScan: org.openingCleanupReferenceScan } : null,
      request: request ? { id: request._id, status: request.status, step: request.currentStepIndex } : null,
      drafts: drafts.map(draft => ({ id: draft._id, status: draft.status, results: draft.allocationResults ?? [] })),
      commissions: commissions.map(row => ({ id: row._id, amountMinor: row.amountMinor, paidMinor: row.paidMinor })),
      recoveries: recoveries.map(row => ({ id: row._id, amountMinor: row.amountDueMinor, paidMinor: row.amountRecoveredMinor })) };
  },
});

async function requireCleanupMemberships(ctx: QueryCtx | MutationCtx, userId: Id<"users">,
  baselineOrgId: Id<"organizations">, known: Set<Id<"organizations">>, primary: boolean) {
  const seats = await ctx.db.query("memberships").withIndex("by_user", q => q.eq("userId", userId)).take(13);
  if (seats.length > 12 || !seats.some(seat => seat.orgId === baselineOrgId)) throw new ConvexError(`${ERR}: cleanup QA baseline is unavailable.`);
  for (const seat of seats) {
    const role = await ctx.db.get(seat.roleId);
    const owner = role?.name === SYSTEM_OWNER_ROLE_NAME && role.isSystemOwnerRole === true;
    const expected = primary ? owner : seat.orgId === baselineOrgId ? role?.name === E2E_APPROVER_ROLE_NAME
      : owner || role?.name === "SENIOR_ACCOUNTANT";
    if (!known.has(seat.orgId) || !role || role.orgId !== seat.orgId || role.isDeleted || !expected) {
      throw new ConvexError(`${ERR}: unexpected cleanup QA membership.`);
    }
  }
}

export const E2E_ORGANIZATION_NAME = "AutoFlow E2E QA Dealership";

/** The salesperson seat — the identity every existing spec runs as. */
export const E2E_PRIMARY_ROLE_NAME = SYSTEM_OWNER_ROLE_NAME;

/**
 * The approving colleague's seat.
 *
 * MANAGER rather than a bespoke role: it is the product's own answer to "who
 * at this dealership may approve a financed deal", and it already carries
 * every permission the approval path needs (asserted below rather than
 * assumed). Inventing an E2E-only permission set here would mean the suite
 * proves an authority configuration no real dealership has.
 */
export const E2E_APPROVER_ROLE_NAME = "MANAGER";

/**
 * The authority the approval E2E path cannot run without.
 *
 * Asserted against the seeded role rather than trusted, so a future edit to
 * `DEFAULT_ROLE_TEMPLATES` that drops one of these fails the bootstrap with a
 * precise reason instead of failing a browser spec twenty minutes later with
 * a spinner that never resolves.
 */
export const E2E_APPROVER_REQUIRED_PERMISSIONS: string[] = [
  PERMISSIONS.APPROVE_FINANCE_APPLICATION,
  PERMISSIONS.REVIEW_FINANCE_APPLICATION,
  PERMISSIONS.APPROVE_REQUESTS,
  PERMISSIONS.VIEW_FINANCE_APPLICATIONS,
  PERMISSIONS.VIEW_FINANCE,
  PERMISSIONS.MANAGE_FINANCE,
];

type SeatKey = "primary" | "approver";

const SEAT_LABEL: Record<SeatKey, string> = {
  primary: "E2E_LOGIN_USER",
  approver: "E2E_APPROVER_USER",
};

const identityValidator = v.object({
  /** Clerk's stable user id (`user_…`) — the JWT `subject` the backend keys on. */
  clerkUserId: v.string(),
  email: v.string(),
  name: v.optional(v.string()),
});

type Identity = { clerkUserId: string; email: string; name?: string };

/**
 * Never echo a whole configured address back into a CI log.
 *
 * The E2E account addresses are repository secrets. GitHub masks known secret
 * values in its own log stream, but a Convex function's error travels through
 * the CLI, the deployment's log stream and the Convex dashboard, none of which
 * know what a GitHub secret is. So an error that has to identify WHICH
 * identity failed names the environment variable, and shows at most enough of
 * the address to tell two apart.
 */
function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "<redacted>";
  const local = email.slice(0, at);
  const head = local.slice(0, 2);
  return `${head}${"*".repeat(Math.max(1, local.length - 2))}@${email.slice(at + 1)}`;
}

function requireNonBlank(value: string, what: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ConvexError(`${ERR}: ${what} is empty. ${what} must be a non-blank value.`);
  }
  return trimmed;
}

function normalizeIdentity(seat: SeatKey, identity: Identity): Identity {
  return {
    clerkUserId: requireNonBlank(identity.clerkUserId, `${SEAT_LABEL[seat]} clerkUserId`),
    email: requireNonBlank(identity.email, `${SEAT_LABEL[seat]} email`).toLowerCase(),
    name: identity.name?.trim() || undefined,
  };
}

function currentCloudUrl(): string | null {
  const raw = process.env.CONVEX_CLOUD_URL;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/**
 * The deployment's own name, taken from the host's first label.
 *
 * Compared instead of the whole URL because the caller's value comes from the
 * CLI's canonical-URL lookup and the server's from its own environment; those
 * are two different sources for one identity and could differ in scheme or
 * suffix without meaning different deployments. The NAME is the identity.
 */
function deploymentNameFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    const [name] = host.split(".");
    return name?.trim() ? name : null;
  } catch {
    return null;
  }
}

/**
 * ⚠️ THE CALLER SAYS WHICH DEPLOYMENT IT MEANT; THE SERVER SAYS WHICH IT IS.
 *
 * `expectedCloudUrl` is the URL the browser will actually talk to, captured
 * from the deploy step. It is EVIDENCE, never authority: a mismatch refuses,
 * and a caller cannot make a match happen by declaring one, because the other
 * half is read from this deployment's own environment. Without it, a
 * `--preview-name` that resolved to some other preview would seed one database
 * while the suite drove another, and every spec would fail as though the
 * product were broken.
 *
 * ⚠️ FAILS CLOSED IN BOTH DIRECTIONS, and that is a deliberate change.
 *
 * An earlier revision returned `"SKIPPED — …"` when either half was missing. As
 * an adversarial reviewer put it: for this mutation's control flow a SKIP has
 * exactly the same effect as a PASS, so the control could have been silently
 * inert on every invocation and nothing would have said so.
 *
 * What made refusing safe was evidence, not preference: PR #278's run
 * `33940299176` seeded a real preview and the mutation returned
 * `"VERIFIED — impressive-ox-948"`. So `CONVEX_CLOUD_URL` **is** populated in
 * the real Convex function runtime, and demanding it costs nothing that works
 * today. Before that run this could only have been asserted; `convex-test` does
 * not set the variable, so no unit test could ever have established it.
 */
function checkDeploymentIdentity(expectedCloudUrl: string | undefined): string {
  const expected = deploymentNameFromUrl(expectedCloudUrl?.trim() || null);
  const actual = deploymentNameFromUrl(currentCloudUrl());

  if (!expected) {
    throw new ConvexError(
      `${ERR}: no expected deployment URL was supplied, so this command cannot prove it is seeding the deployment the ` +
        `browser will drive. Pass \`expectedCloudUrl\` (the workflow takes it from NEXT_PUBLIC_CONVEX_URL). Refusing.`
    );
  }
  if (!actual) {
    throw new ConvexError(
      `${ERR}: this deployment does not expose a readable CONVEX_CLOUD_URL, so its identity cannot be established. ` +
        `Refusing rather than proceeding on an unverifiable target.`
    );
  }
  if (expected !== actual) {
    throw new ConvexError(
      `${ERR}: this command was aimed at deployment "${expected}" but is executing on "${actual}". ` +
        `Seeding one deployment while the browser drives another would fail every spec as though the product were broken. Refusing.`
    );
  }
  return `VERIFIED — ${actual}`;
}

/**
 * Environment variables a configured PRODUCTION or DEV deployment carries and a
 * freshly-claimed preview does not.
 *
 * ⚠️ THIS IS A DENYLIST AND IT IS DEFENCE IN DEPTH, NOT A PROOF. It raises the
 * bar from "no tenant rows right now" to "no tenant rows AND not configured
 * like a real deployment", which removes the realistic version of the residual
 * described at the top of this file: an emptied production deployment still
 * carries `SUPER_ADMIN_EMAILS`, `RESEND_API_KEY` and its webhook secrets long
 * after its tables are cleared.
 *
 * ⚠️ DELIBERATELY EXCLUDES the five variables the project sets as Preview
 * defaults — `CLERK_JWT_ISSUER_DOMAIN`, `CLERK_DEV_JWT_ISSUER_DOMAIN`,
 * `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_APP_URL` and
 * `AUTOFLOW_DEPLOYMENT_CLASS` — because a legitimate preview has exactly
 * those. The last one would be actively self-defeating here: the variable
 * control 5 REQUIRES would become the variable control 3 REFUSES, and no
 * deployment on earth could satisfy both. If a future default is added to the
 * Preview scope and also appears here, marking fails closed and names the
 * variable, which is the safe direction and a one-line fix.
 */
const REAL_DEPLOYMENT_ENV_MARKERS = [
  "SUPER_ADMIN_EMAILS",
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "CLERK_WEBHOOK_SECRET",
  "STRIPE_WEBHOOK_SECRET",
  "TAP_SECRET_API_KEY",
  "PAYMENT_WEBHOOK_SECRET",
  "VAPID_PRIVATE_KEY",
  "INSTAGRAM_APP_SECRET",
  "FACEBOOK_APP_SECRET",
  "WHATSAPP_APP_SECRET",
] as const;

/**
 * The deployment's own declaration of what it is.
 *
 * Set as a Convex project **Default Environment Variable scoped to Preview
 * only**, so every newly-claimed preview carries it and neither production nor
 * dev does. It is not a secret — the safety property is the SCOPE, not the
 * value, which is why the value is a plain word and appears in this file.
 */
const DEPLOYMENT_CLASS_ENV_VAR = "AUTOFLOW_DEPLOYMENT_CLASS";

/** The one accepted value. Compared with `===`; nothing is trimmed or folded. */
const PREVIEW_DEPLOYMENT_CLASS = "preview";

/**
 * Names a deployment-type signal would plausibly arrive under, probed one by
 * one because `process.env` cannot be enumerated in this runtime.
 *
 * Today every one of these is absent on a real preview, which is the evidence
 * behind the module header's claim that Convex exposes no deployment-type
 * signal to a function. It is a probe, not a guard — nothing branches on it.
 */
const DEPLOYMENT_SIGNAL_CANDIDATES = [
  "CONVEX_CLOUD_URL",
  "CONVEX_SITE_URL",
  "CONVEX_DEPLOYMENT",
  "CONVEX_DEPLOYMENT_NAME",
  "CONVEX_DEPLOYMENT_TYPE",
  "CONVEX_ENVIRONMENT",
  "CONVEX_PREVIEW_NAME",
] as const;

function presentRealDeploymentMarkers(): string[] {
  return REAL_DEPLOYMENT_ENV_MARKERS.filter((name) => {
    const value = process.env[name];
    return typeof value === "string" && value.trim().length > 0;
  });
}

// ─── The preview marker ──────────────────────────────────────────────────────

async function readMarker(ctx: QueryCtx | MutationCtx): Promise<Doc<"e2ePreviewBootstrap"> | null> {
  return await ctx.db.query("e2ePreviewBootstrap").first();
}

/**
 * ⚠️ FAIL CLOSED. Every caller of this treats a returned marker as proof that
 * the deployment is a throwaway preview, so an unreadable or foreign marker
 * must refuse rather than degrade.
 */
async function requireMarker(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<"e2ePreviewBootstrap">> {
  // ⚠️ BEFORE the marker is read, not after. A marker is evidence about the
  // moment it was minted; these two are the only checks here that speak to the
  // deployment as it is NOW. Ordering them first also means a deployment that
  // has since become a configured real one is refused with the reason that is
  // actually true of it, rather than with a marker-shaped one.
  assertPreviewDeploymentClass(
    "refusing to honour a preview bootstrap marker on this deployment"
  );
  assertNotConfiguredLikeARealDeployment(
    "refusing to honour a preview bootstrap marker on this deployment"
  );

  const marker = await readMarker(ctx);
  if (!marker) {
    throw new ConvexError(
      `${ERR}: this deployment carries no preview bootstrap marker, so it has not been proven to be a disposable preview. ` +
        `The marker is minted only by \`e2eBootstrap:markPreviewDeployment\`, which the Convex CLI runs through the deploy command's ` +
        `\`--preview-run\` hook on a newly-claimed PREVIEW deployment and never on production. Refusing to seed.`
    );
  }
  assertMarkerBelongsToThisDeployment(marker);
  return marker;
}

/**
 * ⚠️ FAILS CLOSED ON A MISSING HALF, not just on a mismatch.
 *
 * The previous shape was `marker.convexCloudUrl && here && a !== b`, which
 * short-circuits to "fine" whenever either side is absent — so the one case
 * this check exists for (a marker that arrived from somewhere else, most
 * plausibly a snapshot import, and therefore may well carry no URL) was the
 * case it silently permitted. Both halves are now required.
 */
function assertMarkerBelongsToThisDeployment(marker: Doc<"e2ePreviewBootstrap">): void {
  const here = currentCloudUrl();
  if (!here) {
    throw new ConvexError(
      `${ERR}: this deployment does not expose a readable CONVEX_CLOUD_URL, so the marker's claim about which ` +
        `deployment it vouches for cannot be checked. Refusing.`
    );
  }
  if (!marker.convexCloudUrl) {
    throw new ConvexError(
      `${ERR}: the marker on this deployment names no deployment, so it cannot vouch for this one. ` +
        `Re-create the preview so a marker is minted here rather than inherited.`
    );
  }
  if (marker.convexCloudUrl !== here) {
    throw new ConvexError(
      `${ERR}: the preview bootstrap marker on this deployment was minted for ${marker.convexCloudUrl}, but this deployment is ${here}. ` +
        `A marker vouches for exactly one deployment; this one appears to have travelled (a snapshot import, most likely). Refusing to seed.`
    );
  }
}

/**
 * The half of the disposability evidence that is CONFIGURATION rather than
 * STATE — and therefore the half that can honestly be re-checked later.
 *
 * ⚠️ THIS IS SPLIT OUT BECAUSE THE MARKER WAS A ONE-TIME ATTESTATION.
 * `markPreviewDeployment` returned ALREADY_MARKED before re-running any guard,
 * and `requireMarker` only ever checked that a marker existed and named this
 * deployment. So a deployment that was empty and unconfigured at the moment it
 * was marked stayed authorized forever, even after it acquired every marker of
 * a real deployment. Nothing revalidated it. Codex found this on the bounded
 * re-review of ab0c1fdb7 (SCRUM-143-RR-1) and it is correct.
 *
 * The two halves are not interchangeable, which is why only this one moves:
 *
 * - **Row emptiness is STATE.** It is true only before the seed runs, and the
 *   seed legitimately falsifies it. It cannot be a consume-time check.
 * - **These environment variables are CONFIGURATION.** A preview never grows
 *   them, and a real deployment never loses them for long. Re-reading them
 *   costs nothing and is meaningful at every call.
 *
 * ⚠️ It reads `process.env` BY NAME. `process.env` in the Convex function
 * runtime resolves by name and enumerates to nothing, so an implementation
 * that intersected `Object.keys(process.env)` with this list would find
 * nothing on every deployment and fail OPEN everywhere.
 */
/**
 * CONTROL 5 — the deployment must declare itself a preview, right now.
 *
 * ⚠️ THIS IS THE ONLY POSITIVE EVIDENCE OF DEPLOYMENT TYPE IN THIS MODULE —
 * evidence, not proof. It attests that the deployment was CREATED as a preview
 * and has not had its label changed; a deployment promoted to production keeps
 * the label and passes. See the module header for why that residual is real,
 * pre-existing, and bounded by an operational rule rather than by this code.
 *
 * Every other control is an absence: no tenant rows, no production secrets, no
 * foreign URL. Absences are satisfiable by accident — an emptied, deconfigured
 * production deployment satisfies all of them — which is the residual both
 * adversarial reviewers found on PR #278. This one is not satisfiable by
 * ACCIDENT: it has to be configured deliberately, by someone holding
 * deployment-admin authority, and it lives in project settings scoped to
 * Preview rather than in the database, so no wipe restores it.
 *
 * ⚠️ NOT "no caller can supply it" — that is what this comment claimed first
 * and it is wrong: `convex env set --preview-name` works with a preview deploy
 * key. The claim that survives is about accident and about CI, never about
 * impossibility. See the module header.
 *
 * ⚠️ RE-READ AT EVERY BOUNDARY, NEVER REMEMBERED. A marker is evidence about
 * the instant it was minted. This is the current environment. A deployment that
 * was a preview when marked and is not one now must refuse, so this is called
 * by the mint AND by both consumers rather than being folded into the marker.
 *
 * ⚠️ READS `process.env` BY NAME. `process.env` in the Convex function
 * runtime resolves by name and enumerates to nothing — measured, see
 * `convexEnvProbe`. Any version of this written as a scan of `Object.keys`
 * would find nothing on every deployment and fail OPEN everywhere.
 *
 * ⚠️ THE OBSERVED VALUE IS NEVER PRINTED. The refusal says whether a
 * declaration was absent or merely different, and stops there. Interpolating an
 * environment value into a message that reaches a CI log is the same taint
 * class (`jssecurity:S5145`) already fixed once on this branch, and the value
 * here is by definition one this deployment was not supposed to hold.
 */
function assertPreviewDeploymentClass(refusal: string): void {
  const declared = process.env[DEPLOYMENT_CLASS_ENV_VAR];
  if (declared === PREVIEW_DEPLOYMENT_CLASS) {
    return;
  }
  const observed =
    typeof declared === "string" && declared.length > 0
      ? "it declares a different class"
      : "it declares no class at all";
  throw new ConvexError(
    `${ERR}: ${refusal} — ${observed}. Only a deployment that declares ` +
      `${DEPLOYMENT_CLASS_ENV_VAR}="${PREVIEW_DEPLOYMENT_CLASS}" may mint or honour a preview bootstrap marker, and the ` +
      `declaration is re-read on every call rather than taken from the marker. That variable is a Convex project Default ` +
      `Environment Variable scoped to PREVIEW ONLY; it must never be set on production or dev. The observed value is ` +
      `deliberately not printed.`
  );
}

function assertNotConfiguredLikeARealDeployment(refusal: string): void {
  const configured = presentRealDeploymentMarkers();
  if (configured.length > 0) {
    throw new ConvexError(
      `${ERR}: ${refusal} — it carries environment variables that only a configured ` +
        `production or dev deployment has (${configured.join(", ")}). A freshly-claimed preview has none of them. ` +
        `If one of these was legitimately added to the project's PREVIEW default environment variables, remove it from ` +
        `REAL_DEPLOYMENT_ENV_MARKERS in convex/e2eBootstrap.ts.`
    );
  }
}

/**
 * The deployment holds no tenant data AND is not configured like a real one.
 *
 * ⚠️ NAMED FOR WHAT IT PROVES. This was called `assertDeploymentIsPristine`,
 * and both adversarial reviewers on PR #278 landed on the same objection: the
 * name and its surrounding comments claimed the marker "cannot be minted on a
 * deployment that holds real tenants", while the code only ever established
 * "no rows exist in three tables at this instant" — a strictly weaker, purely
 * temporal condition. The gap is not academic for this repository, where
 * SCRUM-231 plans to empty production.
 *
 * Every check here is read from server state a caller cannot influence: loaded
 * rows and the deployment's own environment. None of them is a proof of
 * deployment TYPE, because Convex exposes no such signal to a function — see
 * the file header.
 */
async function assertDeploymentLooksDisposable(ctx: MutationCtx): Promise<void> {
  assertNotConfiguredLikeARealDeployment("refusing to mark this deployment");

  const org = await ctx.db.query("organizations").first();
  if (org) {
    throw new ConvexError(
      `${ERR}: refusing to mark this deployment — it already contains at least one organization (${org._id}). ` +
        `The preview marker may only be minted on an empty, freshly-claimed preview deployment.`
    );
  }
  const membership = await ctx.db.query("memberships").first();
  if (membership) {
    throw new ConvexError(
      `${ERR}: refusing to mark this deployment — it already contains at least one membership (${membership._id}). ` +
        `The preview marker may only be minted on an empty, freshly-claimed preview deployment.`
    );
  }
  const user = await ctx.db.query("users").first();
  if (user) {
    throw new ConvexError(
      `${ERR}: refusing to mark this deployment — it already contains at least one user (${user._id}). ` +
        `The preview marker may only be minted on an empty, freshly-claimed preview deployment.`
    );
  }
}

/**
 * Records that this deployment is a disposable E2E preview.
 *
 * Takes no arguments, because the CLI's `--preview-run` hook always invokes
 * its function with `{}` — which is also why the identity binding lives in a
 * second, separately-targeted call rather than here.
 */
export const markPreviewDeployment = internalMutation({
  args: {},
  handler: async (ctx) => {
    // ⚠ BOTH GATES AHEAD OF THE EARLY RETURN. They used to sit only inside
    // `assertDeploymentLooksDisposable`, which the ALREADY_MARKED branch skips
    // entirely — so re-minting on a deployment that had since acquired every
    // marker of a real one quietly succeeded and re-confirmed the authorization.
    //
    // The class check is ordered FIRST at every boundary: it is positive proof
    // of deployment type, the other is a negative heuristic, and refusing on the
    // stronger property gives an operator the reason that is actually true.
    assertPreviewDeploymentClass("refusing to mark this deployment");
    assertNotConfiguredLikeARealDeployment("refusing to mark this deployment");

    const existing = await readMarker(ctx);
    if (existing) {
      assertMarkerBelongsToThisDeployment(existing);
      return { status: "ALREADY_MARKED" as const, markerId: existing._id };
    }

    await assertDeploymentLooksDisposable(ctx);

    // ⚠️ REQUIRED, not best-effort. The marker's whole job downstream is to say
    // WHICH deployment it vouches for; one minted without a recorded URL would
    // authorize any deployment it were later copied to, because
    // `assertMarkerBelongsToThisDeployment` can only compare what is there.
    const cloudUrl = currentCloudUrl();
    if (!cloudUrl) {
      throw new ConvexError(
        `${ERR}: this deployment does not expose a readable CONVEX_CLOUD_URL, so a marker minted here could not name ` +
          `the deployment it vouches for. Refusing to mint an unattributable marker.`
      );
    }

    const markerId = await ctx.db.insert("e2ePreviewBootstrap", {
      markedAt: Date.now(),
      convexCloudUrl: cloudUrl,
    });
    return { status: "MARKED" as const, markerId, convexCloudUrl: cloudUrl };
  },
});

// ─── Seat binding ────────────────────────────────────────────────────────────

async function findUserByClerkId(
  ctx: QueryCtx | MutationCtx,
  clerkUserId: string
): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", clerkUserId))
    .unique();
}

/**
 * Idempotent by `clerkId`, which is the key `requireAuth` resolves an
 * authenticated caller through. Binding on anything else — the email, say —
 * would seed a row the signed-in identity never resolves to, and
 * `requireOrCreateAuthenticatedUser` would then insert a SECOND user row on
 * the fixture's first write, leaving the membership attached to the wrong one.
 */
async function upsertUser(
  ctx: MutationCtx,
  seat: SeatKey,
  identity: Identity
): Promise<Doc<"users">> {
  const existing = await findUserByClerkId(ctx, identity.clerkUserId);
  if (existing) {
    const patch: Partial<Doc<"users">> = {};
    if (existing.email !== identity.email) patch.email = identity.email;
    if (identity.name && existing.name !== identity.name) patch.name = identity.name;
    if (existing.disabled) patch.disabled = false;
    if (Object.keys(patch).length > 0) await ctx.db.patch(existing._id, patch);
    const refreshed = await ctx.db.get(existing._id);
    if (!refreshed) {
      throw new ConvexError(`${ERR}: ${SEAT_LABEL[seat]}'s user row vanished mid-bootstrap.`);
    }
    return refreshed;
  }

  const collision = await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", identity.email))
    .first();
  if (collision) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]} (${maskEmail(identity.email)}) resolves to Clerk user ${identity.clerkUserId}, ` +
        `but this deployment already holds a different user row with that address (clerkId ${collision.clerkId}). ` +
        `Two Clerk identities cannot share one address; check which Clerk instance the E2E secrets belong to.`
    );
  }

  const userId = await ctx.db.insert("users", {
    clerkId: identity.clerkUserId,
    email: identity.email,
    name: identity.name,
  });
  const created = await ctx.db.get(userId);
  if (!created) {
    throw new ConvexError(`${ERR}: failed to create ${SEAT_LABEL[seat]}'s user row.`);
  }
  return created;
}

async function findRoleByName(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  name: string
): Promise<Doc<"roles"> | null> {
  const roles = await ctx.db
    .query("roles")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  return roles.find((role) => role.name === name && !role.isDeleted) ?? null;
}

async function membershipsOf(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">
): Promise<Doc<"memberships">[]> {
  return await ctx.db
    .query("memberships")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
}

/**
 * ⚠️ A MEMBERSHIP IN ANOTHER ORGANIZATION IS A REFUSAL, NOT SOMETHING TO FIX.
 *
 * The suite's whole contract is that both identities operate inside ONE
 * dealership. An identity that already belongs somewhere else means either the
 * deployment is not the pristine preview this believes it is, or a previous
 * run seeded a different org — and silently adding a second membership would
 * make `organizations.listMine` order-dependent, so the fixtures would land in
 * whichever dealership happened to sort first.
 */
async function bindMembership(
  ctx: MutationCtx,
  seat: SeatKey,
  user: Doc<"users">,
  orgId: Id<"organizations">,
  roleName: string
): Promise<{ membershipId: Id<"memberships">; roleId: Id<"roles">; created: boolean }> {
  const role = await findRoleByName(ctx, orgId, roleName);
  if (!role) {
    throw new ConvexError(
      `${ERR}: the QA organization has no role named ${roleName}, so ${SEAT_LABEL[seat]} cannot be seated. ` +
        `Roles are seeded from DEFAULT_ROLE_TEMPLATES; a rename there needs the same rename here.`
    );
  }

  if (seat === "approver") {
    // Ensure the approver role in this dealership carries all permissions
    // required by the E2E suite (deal approval, LTV visibility, and manual journal approval).
    const missingPermissions = E2E_APPROVER_REQUIRED_PERMISSIONS.filter(
      (p) => !role.permissions.includes(p as any)
    );
    if (missingPermissions.length > 0) {
      const updated = [...role.permissions, ...missingPermissions] as any;
      await ctx.db.patch(role._id, { permissions: updated });
      role.permissions = updated;
    }
  }

  const existing = await membershipsOf(ctx, user._id);
  const foreign = existing.filter((m) => m.orgId !== orgId);
  if (foreign.length > 0) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]} (${maskEmail(user.email)}) already belongs to a DIFFERENT organization ` +
        `(${foreign.map((m) => m.orgId).join(", ")}) on this deployment, while the QA organization is ${orgId}. ` +
        `Both E2E identities must sit in the same dealership. Refusing to add a second membership.`
    );
  }

  const here = existing.find((m) => m.orgId === orgId);
  if (here) {
    if (here.roleId !== role._id) {
      await ctx.db.patch(here._id, { roleId: role._id });
    }
    return { membershipId: here._id, roleId: role._id, created: false };
  }

  const membershipId = await ctx.db.insert("memberships", {
    orgId,
    userId: user._id,
    roleId: role._id,
  });
  return { membershipId, roleId: role._id, created: true };
}

// ─── Org-level baseline ──────────────────────────────────────────────────────

/**
 * The minimum an authenticated page needs to render — and no more.
 *
 * `enabledPaymentTypes` carries INSTALLMENT because the financed-deal and
 * profit-approval specs enter through the installment sale button, which the
 * sales page only renders when the org enables that payment type.
 */
async function seedOrgBaseline(ctx: MutationCtx, orgId: Id<"organizations">): Promise<void> {
  const settings = await ctx.db
    .query("orgSettings")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .first();
  if (!settings) {
    await ctx.db.insert("orgSettings", {
      orgId,
      currency: DEFAULT_SETTINGS.currency,
      currencySymbol: DEFAULT_SETTINGS.currencySymbol,
      enabledPaymentTypes: [...DEFAULT_SETTINGS.enabledPaymentTypes],
      dealershipName: E2E_ORGANIZATION_NAME,
    });
  }

  const existingSources = await ctx.db
    .query("orgLeadSources")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .first();
  if (!existingSources) {
    for (let i = 0; i < DEFAULT_LEAD_SOURCES.length; i++) {
      await ctx.db.insert("orgLeadSources", {
        orgId,
        label: DEFAULT_LEAD_SOURCES[i],
        isActive: true,
        order: i,
      });
    }
  }

  const existingStages = await ctx.db
    .query("orgPipelineStages")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  const existingKeys = new Set(existingStages.map((stage) => stage.stageKey));
  for (const stage of DEFAULT_STAGES) {
    if (!existingKeys.has(stage.stageKey)) {
      await ctx.db.insert("orgPipelineStages", { orgId, ...stage, isActive: true });
    }
  }
}

/**
 * Seeds the accounting baseline needed by the accounting and finance E2E suites:
 * Chart of Accounts: standard accounts from DEFAULT_CHART, with active status and manual posting flags.
 *
 * Accounting periods are intentionally NOT seeded here: Accounting Cloud Rehearsal
 * (scripts/accountingRehearsalCases.mjs) relies on openTheBooks creating a single open
 * period for the current month so that closing it in case P1 leaves zero open periods.
 * E2E tests needing specific past/future periods create or open them in their test setups.
 */
async function seedAccountingBaseline(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  ownerUserId: Id<"users">
): Promise<void> {
  const existingAccount = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .first();

  const now = Date.now();

  if (!existingAccount) {
    for (const def of DEFAULT_CHART) {
      await ctx.db.insert("chartOfAccounts", {
        orgId,
        code: def.code,
        name: def.name,
        nameAr: def.nameAr,
        type: def.type,
        normalBalance: def.normalBalance,
        isControlAccount: def.isControlAccount,
        allowManualPosting: def.allowManualPosting,
        active: true,
        systemKey: def.systemKey,
        subtype: def.subtype,
        createdAt: now,
        createdBy: ownerUserId,
        updatedAt: now,
        updatedBy: ownerUserId,
      });
    }
  }
}

/** Fixed idempotency key of the seeded legacy draft; the trusted E2E finds it by memo. */
export const E2E_LEGACY_MANUAL_JOURNAL_KEY = "e2e-scrum795-legacy-pending-draft";
export const E2E_LEGACY_MANUAL_JOURNAL_MEMO = "E2E legacy pending draft (SCRUM-795)";

/**
 * Stands in for a manual-journal draft written BEFORE the pilot switch, so the
 * trusted E2E can prove on a REAL backend that `approveManualJournal` is refused
 * (owner verification requirement, SCRUM-795 c22479). It runs only under the
 * preview marker the bootstrap already requires, and is idempotent: the fixed
 * key is looked up first and nothing is inserted when it already exists.
 */
async function seedLegacyManualJournalDraft(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  ownerUserId: Id<"users">
): Promise<void> {
  const existing = await ctx.db
    .query("manualJournalDrafts")
    .withIndex("by_org_idempotency", (q) =>
      q.eq("orgId", orgId).eq("idempotencyKey", E2E_LEGACY_MANUAL_JOURNAL_KEY)
    )
    .first();
  if (existing) return;

  const accounts = await ctx.db
    .query("chartOfAccounts")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .take(500);
  const manual = accounts.filter((a) => a.active && a.allowManualPosting === true);
  if (manual.length < 2) {
    throw new ConvexError(
      `${ERR}: the seeded chart has fewer than two active manual-posting accounts, so the SCRUM-795 legacy draft cannot be seeded.`
    );
  }

  await ctx.db.insert("manualJournalDrafts", {
    orgId,
    status: "PENDING_APPROVAL",
    memo: E2E_LEGACY_MANUAL_JOURNAL_MEMO,
    lines: [
      { accountId: manual[0]._id, debitMinor: 10_000, creditMinor: 0 },
      { accountId: manual[1]._id, debitMinor: 0, creditMinor: 10_000 },
    ],
    accountingDate: Date.UTC(2026, 7, 15),
    // SCRUM-1142: approval refuses a draft with no saved currency. This seed proves the two-person rule, so it is saved
    // in the organization's currency like a draft the create door would have written.
    currency: canonicalCurrency(await resolveManualJournalDefaultCurrency(ctx, orgId)) ?? "JOD",
    idempotencyKey: E2E_LEGACY_MANUAL_JOURNAL_KEY,
    createdBy: ownerUserId,
    createdAt: Date.now(),
  });
}

// ─── The bootstrap ───────────────────────────────────────────────────────────

/**
 * Resolves the one QA organization, creating it on the first run.
 *
 * The marker's `orgId` is the identity — not the organization's NAME. A name
 * match would happily adopt an unrelated organization that someone happened to
 * call the same thing, which on a deployment this is not supposed to be
 * running against is exactly the wrong direction to fail in.
 */
async function resolveQaOrganization(
  ctx: MutationCtx,
  marker: Doc<"e2ePreviewBootstrap">,
  ownerUserId: Id<"users">
): Promise<{ orgId: Id<"organizations">; created: boolean }> {
  if (marker.orgId) {
    const existing = await ctx.db.get(marker.orgId);
    if (existing) return { orgId: existing._id, created: false };
    throw new ConvexError(
      `${ERR}: the marker points at organization ${marker.orgId}, which no longer exists on this deployment. ` +
        `Re-create the preview deployment rather than seeding a second dealership beside a dangling pointer.`
    );
  }

  const stray = await ctx.db.query("organizations").first();
  if (stray) {
    throw new ConvexError(
      `${ERR}: this deployment already holds organization ${stray._id} ("${stray.name}") that the E2E bootstrap did not create. ` +
        `Refusing to add a QA dealership beside existing tenant data.`
    );
  }

  const orgId = await createOrganizationWithDefaultRoles(ctx, {
    name: E2E_ORGANIZATION_NAME,
    ownerUserId,
  });
  return { orgId, created: true };
}

/**
 * Seeds the QA dealership and seats both configured Clerk identities in it.
 *
 * Idempotent: a second run against the same preview re-uses the organization,
 * the roles, the users and the memberships, and adds nothing. That is what
 * lets `auth.setup.ts` stop guessing whether a previous run already seeded
 * anything — it never has to look.
 */
export const bootstrapE2EOrganization = internalMutation({
  args: {
    primary: identityValidator,
    approver: identityValidator,
    /** The URL the browser will drive. Evidence, checked against this deployment's own. */
    expectedCloudUrl: v.optional(v.string()),
    /**
     * SCRUM-795: opt-in. Seeds one legacy PENDING_APPROVAL manual-journal draft.
     * Absent/false seeds nothing, because a pending draft blocks period close
     * and the accounting rehearsal must not inherit one.
     */
    seedLegacyManualJournalDraft: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const deploymentIdentity = checkDeploymentIdentity(args.expectedCloudUrl);
    const marker = await requireMarker(ctx);

    const primary = normalizeIdentity("primary", args.primary);
    const approver = normalizeIdentity("approver", args.approver);

    // ⚠️ SEPARATION OF DUTIES IS SEEDED, NOT ASSUMED. `approveDealerPurchaseAmount`
    // and `updateStatus` both refuse the application's own salesperson. Seat the
    // same person twice and every approval spec fails deep inside a wizard with
    // a permissions-shaped error, rather than here with the real reason.
    if (primary.clerkUserId === approver.clerkUserId) {
      throw new ConvexError(
        `${ERR}: ${SEAT_LABEL.primary} and ${SEAT_LABEL.approver} resolve to the same Clerk user (${primary.clerkUserId}). ` +
          `AutoFlow refuses to let one person both create and approve a deal, so the approval E2E path cannot be driven by one identity. ` +
          `Provision a second Clerk account rather than pointing both secrets at one.`
      );
    }
    if (primary.email === approver.email) {
      throw new ConvexError(
        `${ERR}: ${SEAT_LABEL.primary} and ${SEAT_LABEL.approver} carry the same address (${maskEmail(primary.email)}). ` +
          `The two seats must be two different people.`
      );
    }

    const primaryUser = await upsertUser(ctx, "primary", primary);
    const { orgId, created: orgCreated } = await resolveQaOrganization(ctx, marker, primaryUser._id);
    const approverUser = await upsertUser(ctx, "approver", approver);

    const primarySeat = await bindMembership(
      ctx,
      "primary",
      primaryUser,
      orgId,
      E2E_PRIMARY_ROLE_NAME
    );
    const approverSeat = await bindMembership(
      ctx,
      "approver",
      approverUser,
      orgId,
      E2E_APPROVER_ROLE_NAME
    );

    await seedOrgBaseline(ctx, orgId);
    await seedAccountingBaseline(ctx, orgId, primaryUser._id);
    if (args.seedLegacyManualJournalDraft === true) {
      await seedLegacyManualJournalDraft(ctx, orgId, primaryUser._id);
    }

    await ctx.db.patch(marker._id, { orgId, bootstrappedAt: Date.now() });

    return {
      orgId,
      deploymentIdentity,
      organizationCreated: orgCreated,
      primary: {
        userId: primaryUser._id,
        roleName: E2E_PRIMARY_ROLE_NAME,
        membershipCreated: primarySeat.created,
      },
      approver: {
        userId: approverUser._id,
        roleName: E2E_APPROVER_ROLE_NAME,
        membershipCreated: approverSeat.created,
      },
    };
  },
});

// ─── The preflight ───────────────────────────────────────────────────────────

async function describeSeat(
  ctx: QueryCtx,
  seat: SeatKey,
  clerkUserId: string,
  orgId: Id<"organizations">
): Promise<{ userId: Id<"users">; roleName: string; permissions: string[] }> {
  const user = await findUserByClerkId(ctx, clerkUserId);
  if (!user) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]} (Clerk user ${clerkUserId}) has no user row on this deployment, ` +
        `so it belongs to no dealership and will land on the orgless "How will you be using AutoFlow?" screen. ` +
        `The bootstrap did not run, or ran against a different deployment.`
    );
  }
  if (user.disabled) {
    throw new ConvexError(`${ERR}: ${SEAT_LABEL[seat]} is disabled on this deployment.`);
  }

  const memberships = await membershipsOf(ctx, user._id);
  if (memberships.length === 0) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]} (${maskEmail(user.email)}) has a user row but NO membership, ` +
        `so it belongs to no dealership. The bootstrap did not seat it.`
    );
  }
  const foreign = memberships.filter((m) => m.orgId !== orgId);
  if (foreign.length > 0) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]} belongs to organization(s) ${foreign
        .map((m) => m.orgId)
        .join(", ")}, not the QA organization ${orgId}. Both identities must sit in the same dealership.`
    );
  }

  const membership = memberships[0];
  const role = await ctx.db.get(membership.roleId);
  if (!role) {
    throw new ConvexError(
      `${ERR}: ${SEAT_LABEL[seat]}'s membership points at role ${membership.roleId}, which does not exist.`
    );
  }
  return { userId: user._id, roleName: role.name, permissions: role.permissions };
}

/**
 * Proves the seeded state is actually usable BEFORE a browser starts.
 *
 * Separate from the bootstrap on purpose. The bootstrap's own success proves
 * that its writes did not throw; it does not prove that what is now on the
 * deployment satisfies the suite's contract — a mutation that took the "reuse
 * everything" path on a half-seeded preview would report success either way.
 * This re-reads the state from scratch and fails with the specific reason, so
 * an infrastructure fault reports as an infrastructure fault instead of as
 * twenty product specs timing out.
 */
export const assertE2EBootstrap = internalQuery({
  args: {
    primaryClerkUserId: v.string(),
    approverClerkUserId: v.string(),
    expectedCloudUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // ⚠️ ORDERED DIFFERENTLY FROM `bootstrapE2EOrganization` ON PURPOSE, AND
    // IT IS WORTH KNOWING WHY BEFORE DEBUGGING A MISFIRED JOB. That mutation
    // runs `checkDeploymentIdentity` FIRST and reaches these two gates through
    // `requireMarker`; this query runs these two FIRST and the identity check
    // after. Every one of them is fail-closed and synchronous, so the same
    // deployment is refused either way — but the two functions report a
    // DIFFERENT reason for one underlying cause, which is exactly the sort of
    // thing that sends an operator down the wrong path. The asymmetry predates
    // control 5 (it already existed for the real-deployment denylist); control
    // 5 inherited the position rather than introducing a new inconsistency.
    // Raised by the Sonnet MAX seat on PR #278 as a LOW.
    //
    // ⚠️ THE SAME TWO GATES AS `requireMarker`, deliberately repeated.
    // This query reads the marker itself rather than going through
    // `requireMarker`, because its marker-absence message is a preflight
    // diagnostic ("nothing has been seeded here") rather than a refusal to
    // seed. That divergence is exactly how the two readers came to enforce
    // different rules, so every gate they must share is stated in both. A
    // preflight that vouched for a deployment the seed would refuse is worse
    // than no preflight: it is a green light for a red door.
    assertPreviewDeploymentClass(
      "refusing to honour a preview bootstrap marker on this deployment"
    );
    assertNotConfiguredLikeARealDeployment(
      "refusing to honour a preview bootstrap marker on this deployment"
    );

    const deploymentIdentity = checkDeploymentIdentity(args.expectedCloudUrl);
    const marker = await readMarker(ctx);
    if (!marker) {
      throw new ConvexError(
        `${ERR}: no preview bootstrap marker on this deployment — nothing has been seeded here.`
      );
    }
    assertMarkerBelongsToThisDeployment(marker);
    if (!marker.orgId || !marker.bootstrappedAt) {
      throw new ConvexError(
        `${ERR}: this deployment is marked as a preview but was never seeded (no QA organization recorded on the marker).`
      );
    }

    const org = await ctx.db.get(marker.orgId);
    if (!org) {
      throw new ConvexError(
        `${ERR}: the QA organization ${marker.orgId} recorded on the marker no longer exists.`
      );
    }
    if (org.suspended) {
      throw new ConvexError(`${ERR}: the QA organization ${org._id} is suspended.`);
    }

    const primaryClerkUserId = requireNonBlank(args.primaryClerkUserId, "primaryClerkUserId");
    const approverClerkUserId = requireNonBlank(args.approverClerkUserId, "approverClerkUserId");
    if (primaryClerkUserId === approverClerkUserId) {
      throw new ConvexError(
        `${ERR}: both seats resolve to Clerk user ${primaryClerkUserId}; separation of duties makes the approval path undrivable.`
      );
    }

    const primary = await describeSeat(ctx, "primary", primaryClerkUserId, org._id);
    const approver = await describeSeat(ctx, "approver", approverClerkUserId, org._id);

    if (primary.userId === approver.userId) {
      throw new ConvexError(
        `${ERR}: both seats resolve to the same user row (${primary.userId}).`
      );
    }

    const held = new Set(approver.permissions);
    const missing = E2E_APPROVER_REQUIRED_PERMISSIONS.filter((p) => !held.has(p));
    if (missing.length > 0) {
      throw new ConvexError(
        `${ERR}: ${SEAT_LABEL.approver} holds role "${approver.roleName}", which is missing ${missing.join(", ")}. ` +
          `The approval E2E path cannot be driven without it.`
      );
    }

    const hasAccounts = await ctx.db
      .query("chartOfAccounts")
      .withIndex("by_org", (q) => q.eq("orgId", org._id))
      .first();
    if (!hasAccounts) {
      throw new ConvexError(
        `${ERR}: QA organization ${org._id} has no Chart of Accounts seeded. The accounting baseline did not run.`
      );
    }

    return {
      orgId: org._id,
      orgName: org.name,
      deploymentIdentity,
      /**
       * CONTROL 5, OBSERVED FROM THE REAL RUNTIME.
       *
       * A constant, not the environment value — and reachable only because
       * `assertPreviewDeploymentClass` did not throw at the top of this
       * handler. So it says exactly one thing, which is the thing worth
       * saying: on this deployment, at this moment, the declaration matched.
       * It exists because a fail-closed check that never runs is
       * indistinguishable from one that always passes, and a CI log that shows
       * only the absence of a refusal cannot tell them apart.
       */
      deploymentClass: `VERIFIED — declared ${PREVIEW_DEPLOYMENT_CLASS}`,
      /**
       * Diagnostic, deliberately narrow: the NAMES (never the values) of the
       * `CONVEX_*` variables this deployment exposes. Names only — `CONVEX_*`
       * names are already public in `convex/utils/env.ts`, so this discloses
       * nothing a reader of the repository lacks.
       *
       * It answers one question cheaply and from the real runtime: does Convex
       * give a function any signal of its deployment's TYPE? The answer is no,
       * which is why control 5 has to be configured rather than read off the
       * platform. If a future Convex release adds one, add its name to
       * `DEPLOYMENT_SIGNAL_CANDIDATES` and it will show up in the CI log.
       *
       * ⚠️ PROBED BY NAME, BECAUSE `process.env` IS NOT ENUMERABLE HERE.
       *
       * An earlier version of this line returned
       * `Object.keys(process.env).filter(n => n.startsWith("CONVEX_"))` and the
       * real preview answered `[]` — in the SAME call whose
       * `deploymentIdentity` came back `VERIFIED`, which is only reachable when
       * `process.env.CONVEX_CLOUD_URL` holds a URL. Direct access works;
       * enumeration returns nothing. So the empty array did not mean "this
       * deployment has no CONVEX_ variables", it meant "this question cannot be
       * asked that way" — and it read as the former.
       *
       * That matters beyond the diagnostic: any future guard here must read
       * `process.env.NAME` directly. `REAL_DEPLOYMENT_ENV_MARKERS` and
       * `assertPreviewDeploymentClass` both already do.
       */
      convexEnvProbe: DEPLOYMENT_SIGNAL_CANDIDATES.filter(
        (name) => (process.env[name] ?? "").trim().length > 0,
      ),
      primary: { userId: primary.userId, roleName: primary.roleName },
      approver: { userId: approver.userId, roleName: approver.roleName },
    };
  },
});

// ─── Hunt seat re-roling (SCRUM-768, SCRUM-760 G8-C) ─────────────────────────

const huntSeatResult = v.object({
  userId: v.id("users"), membershipId: v.id("memberships"), roleId: v.id("roles"),
  roleName: v.string(), permissions: v.array(v.string()), isSystemOwnerRole: v.boolean(),
});

async function readExactHuntSeat(ctx: QueryCtx, orgId: Id<"organizations">,
  seat: SeatKey, clerkUserId: string, expectedRole: string) {
  const template = DEFAULT_ROLE_TEMPLATES.find((role) => role.name === expectedRole);
  if (!template) throw new ConvexError(`${ERR}: unsupported expected role.`);
  const actual = await describeSeat(ctx, seat, requireNonBlank(clerkUserId, "clerkUserId"), orgId);
  const memberships = await membershipsOf(ctx, actual.userId);
  if (memberships.length !== 1) throw new ConvexError(`${ERR}: hunt seat must have exactly one membership.`);
  const membership = memberships[0];
  const role = await ctx.db.get(membership.roleId);
  const expectedPermissions = new Set<string>(template.permissions);
  const held = new Set(actual.permissions);
  if (!role || role.isDeleted || role.orgId !== orgId || actual.roleName !== expectedRole ||
      held.size !== actual.permissions.length || held.size !== expectedPermissions.size ||
      [...held].some((permission) => !expectedPermissions.has(permission)) ||
      Boolean(role.isSystemOwnerRole) !== (expectedRole === "OWNER")) {
    throw new ConvexError(`${ERR}: hunt seat does not hold the exact expected role template.`);
  }
  return { ...actual, membershipId: membership._id, roleId: role._id,
    isSystemOwnerRole: Boolean(role.isSystemOwnerRole) };
}

/** Final hunt fixture only: isolate the QA approver without exercising Team actions. */
export const isolateHuntApprover = internalMutation({
  args: { primaryClerkUserId: v.string(), approverClerkUserId: v.string(),
    expectedApproverRole: v.string(), expectedCloudUrl: v.string() },
  returns: v.object({ orgA: v.id("organizations"), orgB: v.id("organizations"), deploymentIdentity: v.string() }),
  handler: async (ctx, args) => {
    const deploymentIdentity = checkDeploymentIdentity(args.expectedCloudUrl);
    const marker = await requireMarker(ctx);
    if (!marker.orgId || !marker.bootstrappedAt) throw new ConvexError(`${ERR}: hunt preview was never seeded.`);
    const orgA = marker.orgId;
    const org = await ctx.db.get(orgA);
    if (!org || org.suspended) throw new ConvexError(`${ERR}: hunt organization is missing or suspended.`);
    const primary = await readExactHuntSeat(ctx, orgA, "primary", args.primaryClerkUserId, "OWNER");
    const approver = await readExactHuntSeat(ctx, orgA, "approver", args.approverClerkUserId, args.expectedApproverRole);
    if (primary.userId === approver.userId) throw new ConvexError(`${ERR}: two distinct hunt identities are required.`);
    const orgB = await createOrganizationWithDefaultRoles(ctx, {
      name: "AutoFlow E2E QA isolated second dealership", ownerUserId: approver.userId,
    });
    await ctx.db.delete(approver.membershipId);
    return { orgA, orgB, deploymentIdentity };
  },
});

/** Read exact product roles after re-roling; never substitutes for scripted finance preflight. */
export const assertHuntSeats = internalQuery({
  args: {
    primaryClerkUserId: v.string(), approverClerkUserId: v.string(),
    primaryRole: v.string(), approverRole: v.string(), expectedCloudUrl: v.string(),
  },
  returns: v.object({
    orgId: v.id("organizations"), deploymentIdentity: v.string(),
    primary: huntSeatResult, approver: huntSeatResult, settingsState: v.string(),
  }),
  handler: async (ctx, args) => {
    const deploymentIdentity = checkDeploymentIdentity(args.expectedCloudUrl);
    const marker = await requireMarker(ctx);
    if (!marker.orgId || !marker.bootstrappedAt) throw new ConvexError(`${ERR}: hunt preview was never seeded.`);
    const orgId = marker.orgId;
    const org = await ctx.db.get(orgId);
    if (!org || org.suspended) throw new ConvexError(`${ERR}: hunt organization is missing or suspended.`);
    if (args.primaryClerkUserId === args.approverClerkUserId) {
      throw new ConvexError(`${ERR}: hunt seats must be distinct identities.`);
    }
    const primary = await readExactHuntSeat(ctx, orgId, "primary", args.primaryClerkUserId, args.primaryRole);
    const approver = await readExactHuntSeat(ctx, orgId, "approver", args.approverClerkUserId, args.approverRole);
    if (primary.userId === approver.userId) throw new ConvexError(`${ERR}: hunt seats resolve to the same user.`);
    const settings = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", orgId)).unique();
    if (!settings) throw new ConvexError(`${ERR}: hunt settings baseline is missing.`);
    // Read-only preview proof for roles that cannot read orgSettings.get.
    // Reuse its exact allowlist; credentials never enter this diagnostic.
    const settingsState = JSON.stringify(convexToJson(toPublicOrgSettings(settings)));
    return { orgId, deploymentIdentity, primary, approver, settingsState };
  },
});

/**
 * The roles a hunt seat can be moved to: exactly the dealership roles the
 * product seeds.
 *
 * ⚠️ SUPER-ADMIN IS DELIBERATELY ABSENT. It is granted only by the
 * deployment's `SUPER_ADMIN_EMAILS`, which `REAL_DEPLOYMENT_ENV_MARKERS` names
 * as a sign of a real deployment. Setting it on the hunt preview would make
 * every guard in this module refuse that preview (SCRUM-769).
 *
 * ⚠️ SUPPORT AGENT IS DELIBERATELY ABSENT. A real support agent holds ZERO org
 * memberships (the dashboard routes to /support only then), and a seeded seat
 * cannot shed its membership without deleting a row other rows may reference.
 * Granting the agent row on top of a dealership role stacks both authorities
 * and would record false access facts, so support needs its own identity.
 */
export const HUNT_SEAT_ROLES: string[] = DEFAULT_ROLE_TEMPLATES.map((template) => template.name);

/**
 * Moves one already-seeded hunt seat to another role on the disposable preview,
 * so a manual hunt can cover every role with the two Clerk identities the
 * bootstrap already seats.
 *
 * ⚠️ THE TARGET ROLE IS RESET TO ITS PRODUCT TEMPLATE. `bindMembership` widens
 * the approver's role with `E2E_APPROVER_REQUIRED_PERMISSIONS` so the scripted
 * suite can drive approvals. A hunt looking for ACCESS defects must see the
 * permissions a real dealership's role has, so the role is reset here. The QA
 * dealership's roles are preview-only rows; nothing outside this preview reads
 * them.
 *
 * Same gates as the bootstrap: the deployment's identity matches the URL the
 * workflow named, it declares itself a preview, it carries none of a real
 * deployment's configuration, its marker vouches for it and records a seeded
 * QA organization.
 */
export const setHuntSeatRole = internalMutation({
  args: {
    seat: v.union(v.literal("primary"), v.literal("approver")),
    clerkUserId: v.string(),
    role: v.string(),
    expectedCloudUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const deploymentIdentity = checkDeploymentIdentity(args.expectedCloudUrl);
    const marker = await requireMarker(ctx);
    if (!marker.orgId || !marker.bootstrappedAt) {
      throw new ConvexError(
        `${ERR}: this preview was never seeded, so there is no hunt seat to re-role. Run the bootstrap first.`
      );
    }
    if (!HUNT_SEAT_ROLES.includes(args.role)) {
      throw new ConvexError(
        `${ERR}: "${args.role}" is not a hunt role. Allowed: ${HUNT_SEAT_ROLES.join(", ")}.`
      );
    }
    const seat: SeatKey = args.seat;
    const clerkUserId = requireNonBlank(args.clerkUserId, `${SEAT_LABEL[seat]} clerkUserId`);
    const user = await findUserByClerkId(ctx, clerkUserId);
    if (!user) {
      throw new ConvexError(`${ERR}: ${SEAT_LABEL[seat]} has no user row on this preview; it was never seated.`);
    }
    const memberships = await membershipsOf(ctx, user._id);
    const membership = memberships.find((m) => m.orgId === marker.orgId);
    if (!membership || memberships.length !== 1) {
      throw new ConvexError(
        `${ERR}: ${SEAT_LABEL[seat]} must hold exactly one membership, in the QA organization. Refusing to re-role.`
      );
    }

    const template = DEFAULT_ROLE_TEMPLATES.find((t) => t.name === args.role);
    const role = await findRoleByName(ctx, marker.orgId, args.role);
    if (!template || !role) {
      throw new ConvexError(`${ERR}: the QA organization has no role named ${args.role}.`);
    }
    const templatePermissions = [...template.permissions];
    const held = new Set<string>(role.permissions);
    const differs =
      held.size !== templatePermissions.length || templatePermissions.some((p) => !held.has(p));
    if (differs) {
      await ctx.db.patch(role._id, { permissions: templatePermissions });
    }
    if (membership.roleId !== role._id) {
      await ctx.db.patch(membership._id, { roleId: role._id });
    }
    return {
      deploymentIdentity,
      seat,
      role: role.name,
      permissionsResetToTemplate: differs,
    };
  },
});
