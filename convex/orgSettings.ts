import { v, ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { requireTenantAuth, requireOwner } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import { requireFeature } from "./subscriptions";
import { writeAuditLog } from "./utils/auditLog";
import { AppErrorCode, throwAppError } from "./utils/errors";
import { effectiveCommissionMode } from "./utils/commissionMode";
import { isCommissionOwed } from "./utils/commission";
import { toPublicOrgSettings } from "./utils/orgSettingsProjection";
import { ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE } from "./utils/manualJournalSnapshot";

const commissionModeValidator = v.union(v.literal("AUTO_TIERS"), v.literal("AUTO_MEMBER"), v.literal("MANUAL"));

// ─── Defaults ─────────────────────────────────────────────────────────────────

export const DEFAULT_SETTINGS = {
  currency: "JOD",
  currencySymbol: "د.أ",
  enabledPaymentTypes: ["CASH", "INSTALLMENT"],
};

/**
 * Currencies the app can actually denominate money in. This MUST stay a subset
 * of the scale table in `utils/money.ts` — `scaleForCurrency` silently falls
 * back to scale 2 for anything it doesn't recognise, so an unlisted code (say
 * "JD" for the Jordanian Dinar, which is really 3-decimal JOD) would store
 * every amount at the wrong scale. Combined with the change-lock below, that
 * mistake would be permanent. The settings UI offers exactly this list; this is
 * the server-side enforcement of it.
 */
export const SUPPORTED_CURRENCIES = [
  "JOD", "SAR", "AED", "KWD", "EGP", "QAR", "BHD", "OMR", "USD", "EUR", "GBP", "JPY",
] as const;

export function definedPatchFields(fields: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    patch[key] = value;
  }
  return patch;
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/**
 * Returns the org's settings as clients may see them, or null if not yet
 * configured. This is the allowlisted projection, never the raw row: the row also
 * holds the connected accounts' credentials, which no public query returns
 * (SCRUM-843). Backend code that needs one reads the table itself.
 */
export const get = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    // Return null gracefully during logout (brief window before redirect)
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    // Return null gracefully when activeOrgId from localStorage is stale
    // (e.g. different env, user removed from org, shared device) — the
    // OrgProvider will correct activeOrgId once orgs load.
    try {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_SETTINGS]);
    } catch {
      return null;
    }
    const settings = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();
    return settings ? toPublicOrgSettings(settings) : null;
  },
});

// ─── Mutations ────────────────────────────────────────────────────────────────

/**
 * Creates or updates orgSettings for the given org. Owner-only.
 */
export const upsert = mutation({
  args: {
    orgId: v.id("organizations"),
    currency: v.optional(v.string()),
    currencySymbol: v.optional(v.string()),
    vatRate: v.optional(v.number()),
    country: v.optional(v.string()),
    timezone: v.optional(v.string()),
    enabledPaymentTypes: v.optional(v.array(v.string())),
    logoStorageId: v.optional(v.id("_storage")),
    primaryColor: v.optional(v.string()),
    dealershipName: v.optional(v.string()),
    legalCompanyName: v.optional(v.string()),
    dealershipAddress: v.optional(v.string()),
    dealershipPhone: v.optional(v.string()),
    dealershipPhones: v.optional(v.array(v.string())),
    whatsappPhoneNumberId: v.optional(v.string()),
    whatsappApiToken: v.optional(v.string()),
    whatsappWebhookSecret: v.optional(v.string()),
    approvalThresholdEnabled: v.optional(v.boolean()),
    approvalMinProfitPercent: v.optional(v.number()),
    commissionTiers: v.optional(
      v.array(v.object({ minProfitAmount: v.number(), commissionPct: v.number() }))
    ),
    // Accepted for clients built before setCommissionMode; a change is refused below.
    commissionMode: v.optional(commissionModeValidator),
    generatedLeadAutoAssignmentEnabled: v.optional(v.boolean()),
    reservationHoldDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    if (args.reservationHoldDays !== undefined && args.reservationHoldDays <= 0) {
      throw new Error("Reservation hold days must be greater than zero.");
    }
    // The UI is a fixed <Select>, but this mutation is directly callable — and
    // an unrecognised code silently mis-scales every stored amount (see
    // SUPPORTED_CURRENCIES). Validate before the change-lock below runs.
    if (
      args.currency !== undefined &&
      !(SUPPORTED_CURRENCIES as readonly string[]).includes(args.currency)
    ) {
      throw new ConvexError(
        `Unsupported currency "${args.currency}". Supported: ${SUPPORTED_CURRENCIES.join(", ")}.`
      );
    }
    const touchesWhatsApp =
      args.whatsappPhoneNumberId !== undefined ||
      args.whatsappApiToken !== undefined ||
      args.whatsappWebhookSecret !== undefined;
    if (touchesWhatsApp) {
      await requireFeature(ctx, args.orgId, "whatsapp");
    }

    const existing = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();

    // Currency is load-bearing for every stored minor-unit amount (journal
    // lines, payroll, advances, receivables…). Changing it does NOT convert
    // any of them — 500.000 JOD would silently become 5,000.00 USD — so once
    // ANY financial record exists the currency is locked. (Fresh orgs can
    // still pick their currency during onboarding.)
    // The effective current currency is the stored one, or the JOD default when
    // no settings row exists yet (getOrgCurrency does the same). Checking this —
    // rather than `existing && ...` — closes the bypass where a legacy org with
    // financial records but no settings row creates its first row in a new
    // currency.
    const effectiveCurrentCurrency = existing?.currency ?? DEFAULT_SETTINGS.currency;
    if (
      args.currency !== undefined &&
      effectiveCurrentCurrency !== args.currency
    ) {
      // Any of these tables stores a minor-unit amount denominated in the org
      // currency (pendingAccountingEvents covers orgs whose chart isn't set up
      // yet — their events queue rather than post). If any row exists, the
      // currency is load-bearing and must not change without a migration.
      // `expenses` is included because a PENDING expense stores an amount but
      // posts no accounting event/transaction yet — switching currency and then
      // marking it paid would re-denominate the stored amount into the new one.
      // `openingBalanceDrafts` is included for the same reason `expenses` is: a
      // PENDING_APPROVAL draft stores minor-unit amounts denominated in the
      // currency they were entered in, but posts nothing yet. Without this, a
      // FRESH org — which is precisely the case this lock deliberately leaves
      // open for onboarding — could draft an opening balance in JOD, switch to
      // USD (no row in any other table yet), and approve it. Scale is
      // per-currency, so that re-denominates 1,000.000 JOD into 10,000.00 USD
      // across the org's entire starting position, silently and without
      // conversion.
      // `journalEntries` is the other half of that same hole, and it is the one
      // that matters AFTER approval. `postOpeningBalanceDraft` writes
      // journalEntries + journalLines directly and inserts NO accountingEvents
      // row, while the draft leaves PENDING_APPROVAL — so on a fresh org the
      // moment the starting position became real was also the moment every
      // other table here went back to empty and the currency unlocked again.
      // Watched at ANY status and ANY category on purpose: a DRAFT or VALIDATED
      // entry that has not posted yet still stores minor units denominated in
      // the currency it was written in, and a REVERSED one still has lines the
      // reports read. Presence of the row is the invariant, not its status —
      // narrowing this to POSTED would re-open the hole one state earlier.
      // `financeDealFees` and `financeDealCustody` (SCRUM-319): a deal's cost
      // lines and custody advances store minor units in `currency` at the time
      // they were written, post nothing, and feed settlement deductions and
      // recognition later. They were the gap: an org could record a 150.000 JOD
      // licensing estimate on an unpinned deal, switch to USD, and have that
      // row read as 1,500.00 — and the next actual patched onto it at the
      // wrong scale.
      // `financeApplications` is an EXPLICIT CONSERVATIVE EXISTENCE LOCK: the
      // pinned `economicsCurrency` is what needs protecting, but it is an
      // optional field with no index, and sampling the first application to
      // decide whether any is pinned would be a guess. A deal that exists at
      // all already carries quotation, appraisal and approval figures
      // denominated in the org currency of its day, so presence of the row is
      // the invariant — the same rule the journal-entry check applies above.
      // Onboarding stays open: a fresh org has no application.
      // `financeCompanies` is the same EXISTENCE LOCK one step earlier
      // (SCRUM-215 handover costs, PR #303). A company's rules carry minor
      // units with no currency of their own — `feeTemplates[].estimatedAmountMinor`,
      // `minimumCustomerFirstPaymentMinor` — denominated in the org currency
      // of their day, and every application created later SNAPSHOTS them and
      // reads them in the deal's currency. Reproduced before this line: a
      // company configured with a 120.000 JOD valuation fee while the org was
      // otherwise fresh, the org switched to USD, and every later deal expected
      // a 1,200.00 USD valuation. Presence of the row is the invariant.
      // `depositRequests` (SCRUM-444), PENDING only: a waiting request stores a
      // minor-unit amount in the currency it was raised in and posts nothing, so
      // on a fresh org nothing else here is present. Switching currency and then
      // confirming it would post that amount at the new currency's scale. A
      // resolved request is history, and confirm re-checks the currency too.
      // `quotes` (SCRUM-968) is the same EXISTENCE LOCK: a quote stores its
      // price as a bare number with no denomination of its own, and receipt
      // readouts price it in the org currency of the day. Switching after a
      // JOD 20,000 quote and reading it as USD 20,000 misstates the deal. Any
      // stored quote counts, expired ones included, because history and
      // readouts still show them. An org with no quote is unaffected.
      // `manualJournalDrafts` (SCRUM-1142), PENDING_APPROVAL only, the same shape as `openingBalanceDrafts`: a waiting
      // manual journal stores minor units in the currency it was saved in and posts nothing, so on a fresh org nothing
      // else here is present. Approval refuses a draft whose currency changed, so this lock is defence in depth (it
      // stops the change before a preparer's work is invalidated), not the control. A resolved draft is history: a
      // posted one is already covered by `journalEntries`, a rejected one stores nothing that can be posted.
      const [ledger, pending, txns, comp, advances, expenseRow, obDraft, journal, dealFee, dealCustody, financeApp, financeCompany, pendingDepositRequest, anyQuote, pendingManualJournal] = await Promise.all([
        ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("pendingAccountingEvents").withIndex("by_org_status", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("transactions").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("employeeCompensation").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("employeeAdvances").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("expenses").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db
          .query("openingBalanceDrafts")
          .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING_APPROVAL"))
          .first(),
        ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("financeDealFees").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("financeDealCustody").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("financeApplications").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db.query("financeCompanies").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db
          .query("depositRequests")
          .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
          .first(),
        ctx.db.query("quotes").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first(),
        ctx.db
          .query("manualJournalDrafts")
          .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING_APPROVAL"))
          .first(),
      ]);
      const otherRecords =
        ledger || pending || txns || comp || advances || expenseRow || obDraft || journal ||
        dealFee || dealCustody || financeApp || financeCompany || pendingDepositRequest || anyQuote;
      // Only a waiting manual journal stands in the way: say so, and name the way out (the generic text sends the owner
      // to support, which cannot help here).
      if (!otherRecords && pendingManualJournal) {
        throw new ConvexError({
          code: AppErrorCode.ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT,
          message: ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE,
        });
      }
      if (otherRecords) {
        throw new ConvexError(
          "The organization currency cannot be changed after financial records exist — stored amounts are not converted and would be misread. Contact support for a currency migration."
        );
      }
    }

    // SCRUM-778: the commission mode decides whether sales accrue commission
    // with nobody entering an amount, so it changes only through the
    // deliberate `setCommissionMode` door. A mobile bundle shipped before this
    // rule defaults an unset mode to AUTO_MEMBER inside its general settings
    // form and sends it on every save; accepting a CHANGE here would opt the
    // dealership into automatic commission without anyone choosing it.
    // Resending the mode already in force is not a change and still saves.
    if (
      args.commissionMode !== undefined &&
      args.commissionMode !== effectiveCommissionMode(existing)
    ) {
      throw new ConvexError(
        "The commission mode is changed on the Commission settings screen. Update the app and choose it there."
      );
    }

    const { orgId, commissionMode: _resentMode, ...fields } = args;
    if (fields.dealershipPhones !== undefined) {
      fields.dealershipPhones = fields.dealershipPhones.map((phone) => phone.trim()).filter(Boolean);
    }

    if (existing) {
      const patch = definedPatchFields(fields);
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    } else {
      // Create with defaults merged in
      const newId = await ctx.db.insert("orgSettings", {
        orgId,
        currency: fields.currency ?? DEFAULT_SETTINGS.currency,
        currencySymbol: fields.currencySymbol ?? DEFAULT_SETTINGS.currencySymbol,
        enabledPaymentTypes:
          fields.enabledPaymentTypes ?? DEFAULT_SETTINGS.enabledPaymentTypes,
        vatRate: fields.vatRate,
        country: fields.country,
        timezone: fields.timezone,
        logoStorageId: fields.logoStorageId,
        primaryColor: fields.primaryColor,
        dealershipName: fields.dealershipName,
        legalCompanyName: fields.legalCompanyName,
        dealershipAddress: fields.dealershipAddress,
        dealershipPhone: fields.dealershipPhone,
        dealershipPhones: fields.dealershipPhones,
        whatsappPhoneNumberId: fields.whatsappPhoneNumberId,
        whatsappApiToken: fields.whatsappApiToken,
        whatsappWebhookSecret: fields.whatsappWebhookSecret,
        approvalThresholdEnabled: fields.approvalThresholdEnabled,
        approvalMinProfitPercent: fields.approvalMinProfitPercent,
        commissionTiers: fields.commissionTiers,
        generatedLeadAutoAssignmentEnabled: fields.generatedLeadAutoAssignmentEnabled,
        reservationHoldDays: fields.reservationHoldDays,
      });
      return newId;
    }
  },
});

const ACCESS_REFUSAL_CODES: ReadonlySet<string> = new Set([
  AppErrorCode.UNAUTHENTICATED,
  AppErrorCode.UNAUTHORIZED,
  AppErrorCode.FORBIDDEN,
]);

function isAccessRefusal(error: unknown): boolean {
  const data: unknown = error instanceof ConvexError ? error.data : undefined;
  const code = typeof data === "object" && data !== null ? (data as { code?: unknown }).code : undefined;
  return typeof code === "string" && ACCESS_REFUSAL_CODES.has(code);
}

/**
 * SCRUM-778: the commission mode in force, for anyone who reviews commissions.
 * `get` is gated on VIEW_SETTINGS and returns null without it, which the
 * resolver would read as the default — so a commissions reviewer in an automatic
 * organization was shown the manual work queue. Returns null while signed out
 * or when the caller may not view commissions.
 */
export const getCommissionMode = query({
  args: { orgId: v.id("organizations") },
  returns: v.union(commissionModeValidator, v.null()),
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    try {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_COMMISSIONS]);
    } catch (error) {
      // Only an auth or permission refusal means "this caller may not see it".
      // Anything else (a corrupt role, a database fault) must surface, not read
      // as "no access".
      if (isAccessRefusal(error)) return null;
      throw error;
    }
    const settings = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();
    return effectiveCommissionMode(settings);
  },
});

/**
 * SCRUM-778: the only door that changes the commission mode. Owner-only, and
 * called solely from the deliberate mode choice on the Commission settings
 * screens. An org that never chose a mode stays AUTO_MEMBER; MANUAL is reachable
 * only through this audited owner action (project ruling #506).
 */
export const setCommissionMode = mutation({
  args: {
    orgId: v.id("organizations"),
    commissionMode: commissionModeValidator,
  },
  returns: v.id("orgSettings"),
  handler: async (ctx, args) => {
    try {
      const { user } = await requireOwner(ctx, args.orgId);
      const settings = await ctx.db
        .query("orgSettings")
        .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
        .unique();
      const before = effectiveCommissionMode(settings);
      // Already stored as this mode: nothing to patch and nothing to audit. An
      // unset org choosing a mode still writes, because that pins the choice.
      if (settings && settings.commissionMode === args.commissionMode) return settings._id;
      if (before !== "MANUAL" && args.commissionMode === "MANUAL") {
        // Missing and zero amounts do not establish an owed commission. Read the two
        // extrema of stored unpaid amounts instead of scanning paid history or
        // making a zero-commission sale impossible to settle. Both reads share
        // this mutation's transaction with the policy write and audit.
        const unpaidWithAmount = () => ctx.db
          .query("sales")
          .withIndex("by_org_status_live_commissionPaidAt_commissionAmount", (q) =>
            q.eq("orgId", args.orgId).eq("status", "COMPLETED")
              .eq("isDeleted", undefined).eq("commissionPaidAt", undefined)
              .gt("commissionAmount", undefined)
          );
        const [lowest, highest] = await Promise.all([
          unpaidWithAmount().first(),
          unpaidWithAmount().order("desc").first(),
        ]);
        if ([lowest, highest].some((sale) => sale !== null && (
          typeof sale.commissionAmount !== "number" ||
          !Number.isFinite(sale.commissionAmount) || sale.commissionAmount < 0
        ))) {
          throwAppError(
            AppErrorCode.VALIDATION_FAILED,
            "Completed sale commission amounts need accounting review before changing the commission mode."
          );
        }
        if (highest && isCommissionOwed(highest)) {
          throwAppError(
            AppErrorCode.VALIDATION_FAILED,
            "Settle completed sale commissions before switching to manual mode."
          );
        }
      }
      let settingsId: Id<"orgSettings">;
      if (settings) {
        await ctx.db.patch(settings._id, { commissionMode: args.commissionMode });
        settingsId = settings._id;
      } else {
        settingsId = await ctx.db.insert("orgSettings", {
          orgId: args.orgId,
          currency: DEFAULT_SETTINGS.currency,
          currencySymbol: DEFAULT_SETTINGS.currencySymbol,
          enabledPaymentTypes: DEFAULT_SETTINGS.enabledPaymentTypes,
          commissionMode: args.commissionMode,
        });
      }
      await writeAuditLog(ctx, user, {
        action: "commission mode changed",
        targetTable: "orgSettings",
        targetId: settingsId,
        orgId: args.orgId,
        before: { commissionMode: before },
        after: { commissionMode: args.commissionMode },
      });
      return settingsId;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("Failed to change commission mode", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Controls whether automated lead sources assign new leads to SALES members
 * in round-robin order. Owner-only because it changes routing behavior.
 */
export const setGeneratedLeadAutoAssignmentEnabled = mutation({
  args: {
    orgId: v.id("organizations"),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);

    const settings = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();

    if (settings) {
      await ctx.db.patch(settings._id, {
        generatedLeadAutoAssignmentEnabled: args.enabled,
      });
      return settings._id;
    }

    return await ctx.db.insert("orgSettings", {
      orgId: args.orgId,
      currency: DEFAULT_SETTINGS.currency,
      currencySymbol: DEFAULT_SETTINGS.currencySymbol,
      enabledPaymentTypes: DEFAULT_SETTINGS.enabledPaymentTypes,
      generatedLeadAutoAssignmentEnabled: args.enabled,
    });
  },
});

/**
 * Returns the Convex storage URL for the org's logo, or null if not set.
 */
export const getLogoUrl = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    // Same graceful-degradation shape as `get` above: this renders in the
    // Sidebar/TopNav on every dashboard page, so a stale activeOrgId or a
    // mid-logout call must return null rather than throw. It must NOT return
    // another org's logo to a non-member, which is what having no guard at all
    // did — every caller is an authenticated dashboard surface.
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    try {
      await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_SETTINGS]);
    } catch {
      return null;
    }

    const settings = await ctx.db
      .query("orgSettings")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .unique();
    if (!settings?.logoStorageId) return null;
    return await ctx.storage.getUrl(settings.logoStorageId);
  },
});

/**
 * Generates a short-lived upload URL for the org logo. Owner-only.
 */
export const generateLogoUploadUrl = mutation({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.orgId);
    return await ctx.storage.generateUploadUrl();
  },
});
