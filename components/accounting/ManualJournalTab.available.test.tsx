/**
 * SCRUM-1057 part 3 (owner ruling c26401): there is no pilot switch, so the Manual Journal tab shows no "turned off" notice,
 * "New manual journal" is enabled, and "Approve" is disabled only for the preparer's own draft or a draft with no accounting
 * date. This is the limited screen until part 4 (bank picker, reversal, warnings).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { ManualJournalTab } from "./ManualJournalTab";

const state: { drafts: Array<Record<string, unknown>> } = { drafts: [] };

function draft(over: Record<string, unknown>) {
  return {
    _id: "draft_1",
    memo: "Pending draft",
    creatorName: "Someone Else",
    createdBy: "user_other",
    accountingDate: 1726531200000,
    currency: "JOD",
    lines: [
      { accountId: "acc_a", debitMinor: 5000, creditMinor: 0 },
      { accountId: "acc_b", debitMinor: 0, creditMinor: 5000 },
    ],
    ...over,
  };
}

vi.mock("@/components/providers/OrgProvider", () => ({
  useOrg: () => ({ activeOrgId: "org_123" }),
}));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, isRtl: false, locale: "en" }),
}));
vi.mock("@/hooks/useCurrency", () => ({ useCurrency: () => ({ code: "JOD" }) }));
vi.mock("@/hooks/useCurrencyFormatter", () => ({
  useCurrencyFormatter: () => (n: number) => String(n),
  useCurrencyFormatterInCurrency: () => (n: number, currency: string, digits = 0) => `${currency} ${n.toFixed(digits)}`,
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ isOwner: false, isLoading: false, canManageFinance: true, hasPermission: () => true, hasAllPermissions: () => true }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: any, args: any) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "users:getMe") return { _id: "user_me" };
      if (name === "manualJournalCurrency:getManualJournalOrgCurrency") return "JOD";
      if (name === "chartOfAccounts:list") {
        return [
          { _id: "acc_a", name: "Account A", code: "1", allowManualPosting: true },
          { _id: "acc_b", name: "Account B", code: "2", allowManualPosting: true },
        ];
      }
      if (name === "financialAudit:listPendingManualJournals") return state.drafts;
      return undefined;
    },
    useMutation: () => vi.fn(),
  };
});

const approve = () => screen.getByTestId("approve-draft-btn") as HTMLButtonElement;

describe("ManualJournalTab: available as soon as it is released", () => {
  afterEach(() => {
    cleanup();
    state.drafts = [];
  });

  test("no 'turned off' notice and New manual journal is enabled", () => {
    state.drafts = [draft({})];
    render(<ManualJournalTab />);
    expect(screen.queryByTestId("manual-journals-pilot-off-notice")).toBeNull();
    expect((screen.getByTestId("new-manual-journal-btn") as HTMLButtonElement).disabled).toBe(false);
  });

  test("another person's dated draft can be approved and rejected", () => {
    state.drafts = [draft({})];
    render(<ManualJournalTab />);
    expect(approve().disabled).toBe(false);
    expect((screen.getByTestId("reject-draft-btn") as HTMLButtonElement).disabled).toBe(false);
  });

  test("the preparer cannot approve their own draft (two people)", () => {
    state.drafts = [draft({ createdBy: "user_me" })];
    render(<ManualJournalTab />);
    expect(approve().disabled).toBe(true);
  });

  test("a draft with no accounting date cannot be approved", () => {
    state.drafts = [draft({ accountingDate: undefined })];
    render(<ManualJournalTab />);
    expect(approve().disabled).toBe(true);
  });

  test("the retired pilot-off notice is gone from both dictionaries", () => {
    expect((dictionaries.en as Record<string, string>)["ManualJournalsPilotOffNotice"]).toBeUndefined();
    expect((dictionaries.ar as Record<string, string>)["ManualJournalsPilotOffNotice"]).toBeUndefined();
  });
});
