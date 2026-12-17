/**
 * SCRUM-831 Gate B bridge: renders the MOUNTED Approvals page to markup for the
 * static visual gate (`playwright/visual/refund-approval-queue.visual.spec.ts`).
 *
 * Real page, real approvals inbox (rows and Review dialog), real dictionaries, and the
 * permission sets of the SHIPPED default MANAGER and ACCOUNTANT templates; only
 * Convex, Clerk and the provider shells are stubbed.
 *
 * Gated on `REFUND_APPROVAL_VISUAL_FIXTURE=1`; writes only into the per-run
 * directory named by `REFUND_APPROVAL_VISUAL_FIXTURE_DIR`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { DEFAULT_ROLE_TEMPLATES, PERMISSIONS } from "@/convex/utils/permissions";

const stubs = vi.hoisted(() => ({
  locale: "en" as "en" | "ar",
  permissions: new Set<string>(),
  queryResults: new Map<string, unknown>(),
  queried: new Set<string>(),
}));

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => {
      const table = dictionaries[stubs.locale] as Record<string, string>;
      return table[key] || (dictionaries.en as Record<string, string>)[key] || key;
    },
    isRtl: stubs.locale === "ar",
    locale: stubs.locale,
  }),
}));
vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org1" }) }));
vi.mock("@/hooks/useCurrency", () => ({
  useCurrency: () => ({ code: "JOD", format: (n: number) => `${n} JOD` }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useCommandIdentity", () => ({
  useCommandIdentity: () => ({ for: (k: string) => k, retire: () => {} }),
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ isLoading: false, hasPermission: (p: string) => stubs.permissions.has(p) }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      stubs.queried.add(name);
      if (name === "memberships:getMyMembership") return { permissions: [...stubs.permissions], isSystemOwnerRole: false };
      const value = stubs.queryResults.get(name);
      if (typeof value === "function") return (value as () => unknown)();
      return value;
    },
    usePaginatedQuery: (reference: never, args: unknown) => {
      const loading = { results: [], status: "LoadingFirstPage", loadMore: () => undefined };
      if (args === "skip") return loading;
      stubs.queried.add(getFunctionName(reference));
      const value = stubs.queryResults.get(getFunctionName(reference));
      if (typeof value === "function") return (value as () => unknown)();
      return value ?? loading;
    },
    useMutation: () => async () => null,
  };
});

import ApprovalsPage from "@/app/(dashboard)/[orgId]/approvals/page";


const ENABLED = process.env.REFUND_APPROVAL_VISUAL_FIXTURE === "1";
const DIR = process.env.REFUND_APPROVAL_VISUAL_FIXTURE_DIR ?? "";
const QUEUE = "retainedCreditRefunds:listRetainedCreditRefundApprovalQueue";
/** SCRUM-968: the unpaid-balance queue the inbox also reads for `approve:requests`; held empty here. */
const CASH_BALANCE_QUEUE = "cashBalanceViews:listCashBalancePendingApprovals";
const COST_QUEUE = "cashDealCloseout:listPendingNoCostConfirmations";
const PROFIT_QUEUE = "approvals:listPendingApprovals";
const DEPOSIT_QUEUE = "depositRequests:listPending";

const permissionsOf = (role: string): Set<string> =>
  new Set(DEFAULT_ROLE_TEMPLATES.find((template) => template.name === role)!.permissions);

const request = (over: Record<string, unknown>) => ({
  _id: "r1", amountMinor: 1_250_000, currency: "JOD", method: "BANK_TRANSFER",
  reason: "Customer withdrew from the purchase and asked for the cheque amount back.",
  createdAt: Date.UTC(2026, 9, 12), requestedByMe: false, requestedByName: "Dana Haddad",
  customerName: "Layla Haddad", sourceChequeLabel: "Arab Bank #004512", originatingSaleStatus: "CANCELLED",
  ...over,
});
/** The paginated hook's result shape; the server stamps `payoutAvailable` on every row. */
const paged = (
  rows: ReadonlyArray<Record<string, unknown>>,
  payoutAvailable: boolean,
  status: "Exhausted" | "CanLoadMore" | "LoadingMore" = "Exhausted",
) => ({
  results: rows.map((row) => ({ ...row, payoutAvailable })),
  status,
  loadMore: () => undefined,
});
const exhausted = (results: ReadonlyArray<Record<string, unknown>> = []) => ({
  results, status: "Exhausted", loadMore: () => undefined,
});
const ROWS = [
  request({}),
  request({
    _id: "r2", amountMinor: 300_000, customerName: "Omar Nasser", method: "CASH", requestedByMe: true,
    requestedByName: "Sam Khoury", reason: "Duplicate receipt.", sourceChequeLabel: undefined,
    originatingSaleStatus: undefined,
  }),
];

function write(name: string): void {
  writeFileSync(resolve(DIR, `${name}-${stubs.locale}.html`), document.body.innerHTML);
}

/** Every queue the inbox reads, quiet except the ones a state sets; keeps the page out of its loading state. */
function quietQueues(): void {
  stubs.queryResults.set(PROFIT_QUEUE, []);
  stubs.queryResults.set(DEPOSIT_QUEUE, []);
  stubs.queryResults.set(CASH_BALANCE_QUEUE, exhausted());
  stubs.queryResults.set(COST_QUEUE, exhausted());
}

afterEach(() => {
  cleanup();
  stubs.queryResults.clear();
});

describe.skipIf(!ENABLED)("refund approval queue visual fixtures (SCRUM-831)", () => {
  test.each(["en", "ar"] as const)("%s", (locale) => {
    stubs.locale = locale;
    mkdirSync(DIR, { recursive: true });
    const shot = (name: string) => { write(name); cleanup(); };
    /** Decisions live in the Review dialog: open it for one row, then capture the dialog. */
    const review = (testId: string) => fireEvent.click(screen.getByTestId(testId));
    const quietly = (draw: () => void) => {
      const original = console.error;
      console.error = () => undefined;
      try { draw(); } finally { console.error = original; }
    };

    // The pilot: payout reported dark. The row says so; its Approve is disabled beside the reason.
    stubs.permissions = permissionsOf("MANAGER");
    expect(stubs.permissions.has("view:finance")).toBe(false);
    quietQueues();
    stubs.queryResults.set(QUEUE, paged(ROWS, false));
    render(<ApprovalsPage />);
    expect(screen.getAllByTestId("refund-approval-row")).toHaveLength(2);
    expect(screen.getAllByText(dictionaries[locale].RefundApprovalPaused).length).toBeGreaterThan(0);
    shot("manager-pilot");

    render(<ApprovalsPage />);
    review("review-refund-r1");
    expect((screen.getByTestId("decision-APPROVED") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("decision-REJECTED") as HTMLButtonElement).disabled).toBe(false);
    shot("manager-pilot-review");

    // The requester's own row offers no decision, only the reason a different approver must decide.
    render(<ApprovalsPage />);
    review("review-refund-r2");
    expect(screen.queryByTestId("decision-APPROVED")).toBeNull();
    expect(screen.queryByTestId("decision-REJECTED")).toBeNull();
    shot("manager-own-review");

    // Payout open: the list is only a queue; approve and reject are live inside the review.
    stubs.queryResults.set(QUEUE, paged(ROWS, true));
    render(<ApprovalsPage />);
    expect(screen.queryByText(dictionaries[locale].RefundApprovalPaused)).toBeNull();
    shot("manager-open");

    render(<ApprovalsPage />);
    review("review-refund-r1");
    expect((screen.getByTestId("decision-APPROVED") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("decision-REJECTED") as HTMLButtonElement).disabled).toBe(false);
    shot("manager-open-review");

    // A queue longer than one page: Load more offered, then busy while the next page loads.
    stubs.queryResults.set(QUEUE, paged(ROWS, true, "CanLoadMore"));
    render(<ApprovalsPage />);
    shot("manager-more");

    stubs.queryResults.set(QUEUE, paged(ROWS, true, "LoadingMore"));
    render(<ApprovalsPage />);
    shot("manager-loading-more");

    stubs.queryResults.set(QUEUE, paged([], true));
    render(<ApprovalsPage />);
    expect(screen.getByText(dictionaries[locale].NoPendingApprovals)).toBeTruthy();
    shot("manager-empty");

    stubs.queryResults.delete(QUEUE);
    render(<ApprovalsPage />);
    expect(screen.getByTestId("inbox-loading")).toBeTruthy();
    shot("manager-loading");

    stubs.queryResults.set(QUEUE, () => { throw new Error("backend refused (server English)"); });
    quietly(() => render(<ApprovalsPage />));
    expect(screen.getByText(dictionaries[locale].RetainedCreditRefundsLoadFailed)).toBeTruthy();
    expect(screen.queryByText(dictionaries[locale].NoPendingApprovals)).toBeNull();
    shot("manager-failed");

    // SCRUM-455: the mounted page must expose cash confirmations to a custom
    // approval-only role without adding any sales or finance read permission.
    stubs.permissions = new Set([PERMISSIONS.APPROVE_REQUESTS]);
    stubs.queried.clear();
    quietQueues();
    stubs.queryResults.set(QUEUE, paged([], false));
    stubs.queryResults.set(COST_QUEUE, exhausted([
      { applicationId: "cash1", dealReference: "D-001042", confirmVersion: 7 },
    ]));
    render(<ApprovalsPage />);
    review("review-cost-cash1");
    expect(screen.getByRole("button", { name: dictionaries[locale].CashNoCostConfirm })).toBeTruthy();
    expect([...stubs.queried].filter((name) => ![
      "memberships:getMyMembership", PROFIT_QUEUE, QUEUE, COST_QUEUE, CASH_BALANCE_QUEUE,
    ].includes(name))).toEqual([]);
    shot("cash-no-cost-approval-only");

    // A genuine unavailable read stays visible, with no raw error or false empty
    // verdict. Remount after correction models the page reload's UI lifecycle,
    // not a native Convex retry.
    const pendingCash = stubs.queryResults.get(COST_QUEUE);
    stubs.queryResults.set(COST_QUEUE, () => { throw new Error("PRIVATE_CASH_QUERY_DETAIL"); });
    quietly(() => render(<ApprovalsPage />));
    expect(screen.getByText(dictionaries[locale].CashNoCostQueueLoadFailed)).toBeTruthy();
    expect(screen.queryByText("PRIVATE_CASH_QUERY_DETAIL")).toBeNull();
    expect(screen.queryByText(dictionaries[locale].CashNoCostQueueEmpty)).toBeNull();
    expect(screen.queryByText(dictionaries[locale].NoPendingApprovals)).toBeNull();
    shot("cash-no-cost-failed");
    stubs.queryResults.set(COST_QUEUE, pendingCash);
    render(<ApprovalsPage />);
    review("review-cost-cash1");
    expect(screen.getByRole("button", { name: dictionaries[locale].CashNoCostConfirm })).toBeTruthy();
    expect(screen.queryByText(dictionaries[locale].CashNoCostQueueLoadFailed)).toBeNull();
    cleanup();

    // The default ACCOUNTANT holds no approve:requests: no queue, row or decision is offered at all.
    stubs.permissions = permissionsOf("ACCOUNTANT");
    stubs.queryResults.set(QUEUE, paged(ROWS, true));
    render(<ApprovalsPage />);
    expect(screen.queryAllByTestId("refund-approval-row")).toHaveLength(0);
    shot("accountant");
  });
});
