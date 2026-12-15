/**
 * SCRUM-1057 part 4 (ADR D4/D8): "Request reversal" on a posted manual journal in the General Ledger lines dialog.
 * The screen only calls requestManualJournalReversal; every rule (second person, period, statement match) is the server's.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ManualJournalReversalAction } from "./ManualJournalReversalAction";
import { en } from "./__fixtures__/manualJournalScreenKit";

const state: { mutations: Map<string, ReturnType<typeof vi.fn>>; canManageFinance: boolean; failWith: Error | null } = {
  mutations: new Map(), canManageFinance: true, failWith: null,
};

vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_123" }) }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => (en as Record<string, string>)[key] ?? key, isRtl: false, locale: "en" }),
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ isOwner: false, isLoading: false, canManageFinance: state.canManageFinance }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (!state.mutations.has(name)) {
        state.mutations.set(name, vi.fn(async () => {
          if (state.failWith) throw state.failWith;
          return { requestId: "req_1", alreadyRequested: false };
        }));
      }
      return state.mutations.get(name)!;
    },
  };
});

const ENTRY = {
  _id: "je_1", category: "MANUAL", status: "POSTED", accountingEventId: "evt_1",
  accountingDate: Date.UTC(2026, 11, 1), journalNumber: "JE-000042",
};
const request = () => state.mutations.get("manualJournalReversal:requestManualJournalReversal");

beforeEach(() => { state.mutations = new Map(); state.canManageFinance = true; state.failWith = null; });
afterEach(() => cleanup());

describe("ManualJournalReversalAction", () => {
  test("is offered for a posted manual journal that has an accounting event", () => {
    render(<ManualJournalReversalAction entry={ENTRY} />);
    expect(screen.getByTestId("request-manual-reversal-btn")).toBeTruthy();
  });

  test.each([
    ["a system journal", { category: "SYSTEM" }],
    ["an already reversed journal", { status: "REVERSED" }],
    ["a reversal mirror", { category: "REVERSAL" }],
  ])("is not offered for %s", (_label, over) => {
    render(<ManualJournalReversalAction entry={{ ...ENTRY, ...over }} />);
    expect(screen.queryByTestId("request-manual-reversal-btn")).toBeNull();
    expect(screen.queryByTestId("manual-reversal-legacy-note")).toBeNull();
  });

  test("a legacy manual journal (no accounting event) shows why it cannot be reversed here", () => {
    render(<ManualJournalReversalAction entry={{ ...ENTRY, accountingEventId: undefined }} />);
    expect(screen.queryByTestId("request-manual-reversal-btn")).toBeNull();
    expect(screen.getByTestId("manual-reversal-legacy-note").textContent).toContain(en.ManualJournalReversalLegacy);
  });

  test("nothing is rendered without the finance management permission, or while the entry is unknown", () => {
    state.canManageFinance = false;
    const { container, unmount } = render(<ManualJournalReversalAction entry={ENTRY} />);
    expect(container.textContent).toBe("");
    unmount();
    state.canManageFinance = true;
    const second = render(<ManualJournalReversalAction entry={null} />);
    expect(second.container.textContent).toBe("");
  });

  test("a reason and a date are required; the request sends the journal id, the UTC date and the trimmed reason", async () => {
    render(<ManualJournalReversalAction entry={ENTRY} />);
    fireEvent.click(screen.getByTestId("request-manual-reversal-btn"));
    fireEvent.click(await screen.findByTestId("submit-reversal-request-btn"));
    expect(await screen.findByText(en.ManualJournalReversalReasonRequired)).toBeTruthy();
    expect(screen.getByText(en.ManualJournalReversalDateRequired)).toBeTruthy();
    expect(request()?.mock.calls ?? []).toHaveLength(0);

    fireEvent.change(screen.getByTestId("reversal-date"), { target: { value: "2026-12-15" } });
    fireEvent.change(screen.getByTestId("reversal-reason"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("submit-reversal-request-btn"));
    expect(await screen.findByText(en.ManualJournalReversalReasonRequired)).toBeTruthy();
    expect(request()?.mock.calls ?? []).toHaveLength(0);

    fireEvent.change(screen.getByTestId("reversal-reason"), { target: { value: "  Posted to the wrong account  " } });
    fireEvent.click(screen.getByTestId("submit-reversal-request-btn"));
    await waitFor(() => expect(request()).toHaveBeenCalledTimes(1));
    const sent = request()!.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      orgId: "org_123", journalEntryId: "je_1", reversalDate: Date.UTC(2026, 11, 15), reason: "Posted to the wrong account",
    });
    expect(typeof sent.idempotencyKey).toBe("string");
    expect((sent.idempotencyKey as string).length).toBeGreaterThan(8);
  });

  test("a reason over 500 characters is refused before sending", async () => {
    render(<ManualJournalReversalAction entry={ENTRY} />);
    fireEvent.click(screen.getByTestId("request-manual-reversal-btn"));
    fireEvent.change(await screen.findByTestId("reversal-date"), { target: { value: "2026-12-15" } });
    fireEvent.change(screen.getByTestId("reversal-reason"), { target: { value: "x".repeat(501) } });
    fireEvent.click(screen.getByTestId("submit-reversal-request-btn"));
    expect(await screen.findByText(en.ManualJournalReversalReasonRequired)).toBeTruthy();
    expect(request()?.mock.calls ?? []).toHaveLength(0);
  });
});
