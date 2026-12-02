import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { CashBalanceApprovalDecision } from "./CashBalanceApprovalDecision";
import type { CashBalancePendingApprovalView } from "./cashBalanceApprovalView";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "ar", decide: vi.fn() }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    locale: state.locale,
    t: (key: string) => (dictionaries[state.locale] as Record<string, string>)[key] ?? key,
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: () => { throw new Error("the decision card displays the row it is given and reads nothing itself"); },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (name === "cashSaleBalanceApprovals:decideBalanceApproval") return state.decide;
      throw new Error(`unexpected mutation ${name}`);
    },
  };
});
afterEach(() => {
  cleanup();
  state.locale = "en";
  state.decide.mockReset();
});

const en = dictionaries.en;
const orgId = "org1" as Id<"organizations">;
const approvalId = "appr1" as Id<"cashSaleBalanceApprovals">;
const row = (over: Partial<CashBalancePendingApprovalView> = {}): CashBalancePendingApprovalView => ({
  approvalId, currency: "JOD", invoiceMinor: 12_000_000, appliedMinor: 2_000_500, balanceMinor: 9_999_500,
  customerName: "Omar", vehicleLabel: "Toyota Camry 2024", promisedDate: Date.UTC(2026, 11, 20, 9),
  reason: "Customer pays on salary day", requestedByName: "Rami", requestedAt: Date.UTC(2026, 11, 2, 9),
  decisionMode: "MAY_DECIDE", approvalAvailable: true, ...over,
});

test("shows the server's terms exactly, with the request's reason and requester", () => {
  render(<CashBalanceApprovalDecision orgId={orgId} row={row()} />);
  expect(screen.getByText("12,000 JOD")).toBeTruthy();
  expect(screen.getByText("2,000.500 JOD")).toBeTruthy();
  expect(screen.getByText("9,999.500 JOD")).toBeTruthy();
  expect(screen.getByText("Customer pays on salary day")).toBeTruthy();
  expect(screen.getByText("Rami")).toBeTruthy();
  expect(screen.queryByText(en.CashBalanceOwnerSelfNotice)).toBeNull();
});

test("switch off: approve is disabled and points at the paused reason, while reject stays available", () => {
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ approvalAvailable: false })} />);
  const approve = screen.getByRole("button", { name: en.CashBalanceApprove }) as HTMLButtonElement;
  const reject = screen.getByRole("button", { name: en.CashBalanceReject }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  expect(reject.disabled).toBe(false);
  const note = screen.getByRole("note");
  expect(note.textContent).toBe(en.CashBalanceApprovePaused);
  expect(approve.getAttribute("aria-describedby")).toBe(note.id);
});

test("the owner deciding his own deal sees that the approval will be recorded as an owner self-approval", () => {
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "OWNER_SELF" })} />);
  expect(screen.getByText(en.CashBalanceOwnerSelfNotice)).toBeTruthy();
  expect(screen.getByRole("button", { name: en.CashBalanceApprove })).toBeTruthy();
});

test("the requester or salesperson is told another approver must decide, and gets no buttons", () => {
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "OWN_REQUEST" })} />);
  expect(screen.getByText(en.CashBalanceOwnRequest)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

// The server refuses every decision from an impersonated (support) session, whoever asked; the row says so (SESSION_REFUSED).
test.each(["en", "ar"] as const)("an impersonated session is told it cannot decide, and gets no buttons or notes, in %s", (locale) => {
  state.locale = locale;
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "SESSION_REFUSED" })} />);
  expect(screen.getByText(dictionaries[locale].CashBalanceSessionRefused)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(state.decide).not.toHaveBeenCalled();
});

// Buttons are an allowlist (MAY_DECIDE, OWNER_SELF): a mode this build does not know, say one a newer server sends
// before this screen is redeployed, must not fall through to approve and reject.
test.each(["en", "ar"] as const)("a decision mode this screen does not know gets no buttons or notes, only a neutral line, in %s", (locale) => {
  state.locale = locale;
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "SOMETHING_NEW" as never })} />);
  expect(screen.getByText(dictionaries[locale].CashBalanceDecisionUnavailable)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(state.decide).not.toHaveBeenCalled();
});

test("rejecting needs a reason; the reason goes as the decision notes", async () => {
  state.decide.mockResolvedValue(approvalId);
  render(<CashBalanceApprovalDecision orgId={orgId} row={row()} />);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceReject }));
  expect(screen.getByRole("alert").textContent).toBe(en.CashBalanceRejectNeedsReason);
  expect(state.decide).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(en.CashBalanceDecisionReason), { target: { value: " no guarantee " } });
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceReject }));
  await waitFor(() => expect(state.decide).toHaveBeenCalledTimes(1));
  const args = state.decide.mock.calls[0]![0] as Record<string, unknown>;
  expect(args).toMatchObject({ orgId, approvalId, status: "REJECTED", decisionNotes: "no guarantee" });
  expect(String(args.idempotencyKey)).toMatch(/^cash-balance-decide:appr1:REJECTED:/);
  expect((await screen.findByRole("status")).textContent).toBe(en.CashBalanceRejected);
});

test("approving sends APPROVED with its own key", async () => {
  state.decide.mockResolvedValue(approvalId);
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "OWNER_SELF" })} />);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceApprove }));
  await waitFor(() => expect(state.decide).toHaveBeenCalledTimes(1));
  const args = state.decide.mock.calls[0]![0] as Record<string, unknown>;
  expect(args).toMatchObject({ orgId, approvalId, status: "APPROVED" });
  expect(String(args.idempotencyKey)).toMatch(/^cash-balance-decide:appr1:APPROVED:/);
  expect((await screen.findByRole("status")).textContent).toBe(en.CashBalanceApproved);
});

test("a coded refusal shows its translated text", async () => {
  state.decide.mockRejectedValue(new ConvexError({ code: "CASH_BALANCE_APPROVAL_SELF_APPROVAL_REFUSED" }));
  render(<CashBalanceApprovalDecision orgId={orgId} row={row()} />);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceApprove }));
  expect((await screen.findByRole("alert")).textContent).toBe(en.ServerError_CASH_BALANCE_APPROVAL_SELF_APPROVAL_REFUSED);
});

test("Arabic: owner notice and money in Arabic with Western digits", () => {
  state.locale = "ar";
  render(<CashBalanceApprovalDecision orgId={orgId} row={row({ decisionMode: "OWNER_SELF" })} />);
  expect(screen.getByText(dictionaries.ar.CashBalanceOwnerSelfNotice)).toBeTruthy();
  expect(screen.getByText("9,999.500 د.أ")).toBeTruthy();
});
