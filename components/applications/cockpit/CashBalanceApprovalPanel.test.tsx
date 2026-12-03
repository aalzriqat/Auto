import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { CashBalanceApprovalPanel } from "./CashBalanceApprovalPanel";
import type { CashBalanceApplicationView, CashBalanceApprovalRowView } from "./cashBalanceApprovalView";

const state = vi.hoisted(() => ({
  locale: "en" as "en" | "ar",
  request: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    locale: state.locale,
    t: (key: string) => (dictionaries[state.locale] as Record<string, string>)[key] ?? key,
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: () => { throw new Error("the panel displays the view it is given and reads nothing itself"); },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (name === "cashSaleBalanceApprovals:requestBalanceApproval") return state.request;
      if (name === "cashSaleBalanceApprovals:cancelBalanceApproval") return state.cancel;
      throw new Error(`unexpected mutation ${name}`);
    },
  };
});
afterEach(() => {
  cleanup();
  state.locale = "en";
  state.request.mockReset();
  state.cancel.mockReset();
});

const en = dictionaries.en;
const orgId = "org1" as Id<"organizations">;
const applicationId = "app1" as Id<"financeApplications">;
const approvalId = "appr1" as Id<"cashSaleBalanceApprovals">;
const promisedDate = Date.UTC(2026, 11, 20, 9);
const terms = { currency: "JOD", invoiceMinor: 12_000_000, appliedMinor: 2_000_500, balanceMinor: 9_999_500 };
const latest = (over: Partial<CashBalanceApprovalRowView> = {}): CashBalanceApprovalRowView => ({
  approvalId, status: "PENDING", ...terms, promisedDate, reason: "Customer pays on salary day",
  requestedByName: "Rami", requestedAt: Date.UTC(2026, 11, 2, 9), decidedByName: null, decidedAt: null,
  decisionNotes: null, selfApprovedAsOwner: false, validity: "VALID", ...over,
});
const view = (over: Partial<CashBalanceApplicationView> = {}): CashBalanceApplicationView => ({
  applicationId, approvalAvailable: true, handedOver: false, terms, promisedDate,
  canRequest: true, canCancel: false, latest: null, ...over,
});

test("loading says so and offers nothing", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={undefined} />);
  expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("button")).toBeNull();
});

test("shows the server's invoice, deposits applied and balance exactly", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view()} />);
  expect(screen.getByText("12,000 JOD")).toBeTruthy();
  expect(screen.getByText("2,000.500 JOD")).toBeTruthy();
  expect(screen.getByText("9,999.500 JOD")).toBeTruthy();
  expect(screen.getByText(en.CashBalanceNoRequest)).toBeTruthy();
});

test("switch off: to a caller who could request, the request stays visible but disabled, with the reason it points at", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ approvalAvailable: false, canRequest: false })} mayRequest />);
  const submit = screen.getByRole("button", { name: en.CashBalanceRequestSubmit }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  const note = screen.getByRole("note");
  expect(note.textContent).toBe(en.CashBalanceUnavailable);
  expect(submit.getAttribute("aria-describedby")).toBe(note.id);
  expect((screen.getByLabelText(en.CashBalanceRequestReason) as HTMLTextAreaElement).disabled).toBe(true);
});

// Seat 1 follow-up 12: the server folds the switch into canRequest, so while it is dark only the parent's permission says
// who could request. Anyone else is shown neither the request nor the "not available yet" hint.
test("switch off: a caller who could not request sees no request and no not-available hint", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ approvalAvailable: false, canRequest: false })} />);
  expect(screen.queryByRole("button", { name: en.CashBalanceRequestSubmit })).toBeNull();
  expect(screen.queryByLabelText(en.CashBalanceRequestReason)).toBeNull();
  expect(screen.queryByRole("note")).toBeNull();
  expect(screen.getByText("9,999.500 JOD")).toBeTruthy();
});

test("switch on: a caller the server does not let request sees no request, whatever the parent's permission", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ canRequest: false })} mayRequest />);
  expect(screen.queryByRole("button", { name: en.CashBalanceRequestSubmit })).toBeNull();
  expect(screen.queryByRole("note")).toBeNull();
});

test("an absent availability flag is treated as unavailable", () => {
  const partial = { ...view(), approvalAvailable: undefined } as unknown as CashBalanceApplicationView;
  render(<CashBalanceApprovalPanel orgId={orgId} view={partial} />);
  expect((screen.getByRole("button", { name: en.CashBalanceRequestSubmit }) as HTMLButtonElement).disabled).toBe(true);
});

test("no balance: says the deposits cover the invoice and offers no request", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ terms: { ...terms, balanceMinor: 0 }, canRequest: false })} />);
  expect(screen.getByText(en.CashBalanceNoBalance)).toBeTruthy();
  expect(screen.queryByRole("button", { name: en.CashBalanceRequestSubmit })).toBeNull();
});

test("terms the server cannot compute show the unavailable line instead of figures", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ terms: null, canRequest: false })} />);
  expect(screen.getByText(en.CashBalanceTermsUnavailable)).toBeTruthy();
  expect(screen.queryByText("12,000 JOD")).toBeNull();
});

test("a missing promised date says what to do and offers the register action", () => {
  const onRegister = vi.fn();
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ promisedDate: null, canRequest: false })}
    onRegisterPromisedDate={onRegister} />);
  expect(screen.getByText(en.CashBalancePromisedDateMissing)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRegisterPromisedDate }));
  expect(onRegister).toHaveBeenCalledTimes(1);
});

test("requesting needs a reason, then sends the trimmed reason with a retained key", async () => {
  state.request.mockResolvedValue(approvalId);
  render(<CashBalanceApprovalPanel orgId={orgId} view={view()} />);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRequestSubmit }));
  expect(screen.getByRole("alert").textContent).toBe(en.CashBalanceReasonRequired);
  expect(state.request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(en.CashBalanceRequestReason), { target: { value: "  salary day  " } });
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRequestSubmit }));
  await waitFor(() => expect(state.request).toHaveBeenCalledTimes(1));
  const args = state.request.mock.calls[0]![0] as Record<string, unknown>;
  expect(args).toMatchObject({ orgId, applicationId, reason: "salary day" });
  expect(String(args.idempotencyKey)).toMatch(/^cash-balance-request:app1:/);
  expect((await screen.findByRole("status")).textContent).toBe(en.CashBalanceRequested);
});

test("a coded refusal shows its translated text, never the server's English", async () => {
  state.request.mockRejectedValue(new ConvexError({ code: "CASH_BALANCE_APPROVAL_INVALID_DATE", message: "server english" }));
  render(<CashBalanceApprovalPanel orgId={orgId} view={view()} />);
  fireEvent.change(screen.getByLabelText(en.CashBalanceRequestReason), { target: { value: "salary day" } });
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRequestSubmit }));
  expect((await screen.findByRole("alert")).textContent).toBe(en.ServerError_CASH_BALANCE_APPROVAL_INVALID_DATE);
  expect(screen.queryByText("server english")).toBeNull();
});

test("a lost response keeps the same key and freezes the reason for the retry", async () => {
  state.request.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(approvalId);
  render(<CashBalanceApprovalPanel orgId={orgId} view={view()} />);
  const reason = screen.getByLabelText(en.CashBalanceRequestReason) as HTMLTextAreaElement;
  fireEvent.change(reason, { target: { value: "salary day" } });
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRequestSubmit }));
  expect((await screen.findByRole("alert")).textContent).toBe(en.CashBalanceActionFailed);
  expect(screen.getByText(en.CashBalanceRetrySameDetails)).toBeTruthy();
  expect(reason.readOnly).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceRequestSubmit }));
  await waitFor(() => expect(state.request).toHaveBeenCalledTimes(2));
  expect(state.request.mock.calls[1]![0]).toEqual(state.request.mock.calls[0]![0]);
});

test.each([
  ["PENDING", en.CashBalanceStatus_PENDING],
  ["REJECTED", en.CashBalanceStatus_REJECTED],
  ["CANCELLED", en.CashBalanceStatus_CANCELLED],
  ["SUPERSEDED", en.CashBalanceStatus_SUPERSEDED],
  ["CONSUMED", en.CashBalanceStatus_CONSUMED],
] as const)("status %s is named in the user's language", (status, text) => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ latest: latest({ status }) })} />);
  expect(screen.getByText(text)).toBeTruthy();
});

test("an approved, valid approval says it covers the balance", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ canRequest: false, latest: latest({ status: "APPROVED", decidedByName: "Huda" }) })} />);
  expect(screen.getByText(en.CashBalanceStatus_APPROVED)).toBeTruthy();
  expect(screen.getByText(en.CashBalanceCovered)).toBeTruthy();
  expect(screen.queryByText(en.CashBalanceApprovedPaused)).toBeNull();
  expect(screen.queryByText(en.CashBalanceOwnerSelfApproved)).toBeNull();
});

// Seat 2 on 876695fda: the server judges validity without the switch, so after a rollback a live APPROVED+VALID row
// remains while handover, readiness and completion refuse. Every viewer is told it is paused; nothing claims cover.
test.each([
  ["en", false], ["en", true], ["ar", false], ["ar", true],
] as const)("switch off with an approved, valid approval (%s, could request: %s): paused, never covered", (locale, mayRequest) => {
  state.locale = locale;
  const approved = latest({ status: "APPROVED", decidedByName: "Huda" });
  render(<CashBalanceApprovalPanel orgId={orgId} mayRequest={mayRequest}
    view={view({ approvalAvailable: false, canRequest: false, latest: approved })} />);
  const words = dictionaries[locale];
  expect(screen.queryByText(words.CashBalanceCovered)).toBeNull();
  expect(within(screen.getByTestId("cash-balance-latest")).getByText(words.CashBalanceApprovedPaused)).toBeTruthy();
});

test.each([
  ["TERMS_CHANGED", en.CashBalanceValidity_TERMS_CHANGED],
  ["DATE_CHANGED", en.CashBalanceValidity_DATE_CHANGED],
  ["PROMISE_EXPIRED", en.CashBalanceValidity_PROMISE_EXPIRED],
  ["NOT_CASH", en.CashBalanceValidity_NOT_CASH],
] as const)("an approval the server no longer honours (%s) says why and does not claim cover", (validity, text) => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ latest: latest({ status: "APPROVED", validity }) })} />);
  expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByText(en.CashBalanceCovered)).toBeNull();
  expect(screen.getByRole("button", { name: en.CashBalanceRequestNew })).toBeTruthy();
});

test("an owner self-approval is labelled as such", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ canRequest: false, latest: latest({ status: "APPROVED", selfApprovedAsOwner: true }) })} />);
  expect(screen.getByText(en.CashBalanceOwnerSelfApproved)).toBeTruthy();
});

test("cancelling a pending request asks for a reason, then sends it", async () => {
  state.cancel.mockResolvedValue(approvalId);
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ canRequest: false, canCancel: true, latest: latest() })} />);
  fireEvent.click(screen.getByRole("button", { name: en.CashBalanceCancel }));
  const form = screen.getByRole("group", { name: en.CashBalanceCancel });
  fireEvent.click(within(form).getByRole("button", { name: en.CashBalanceCancelConfirm }));
  expect(within(form).getByRole("alert").textContent).toBe(en.CashBalanceReasonRequired);
  fireEvent.change(within(form).getByLabelText(en.CashBalanceCancelReason), { target: { value: "customer paid in full" } });
  fireEvent.click(within(form).getByRole("button", { name: en.CashBalanceCancelConfirm }));
  await waitFor(() => expect(state.cancel).toHaveBeenCalledTimes(1));
  expect(state.cancel.mock.calls[0]![0]).toMatchObject({ orgId, approvalId, reason: "customer paid in full" });
  expect((await screen.findByRole("status")).textContent).toBe(en.CashBalanceCancelled);
});

test("after handover a pending request cannot be cancelled and the screen says why", () => {
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ handedOver: true, canRequest: false, canCancel: false, latest: latest() })} />);
  expect(screen.queryByRole("button", { name: en.CashBalanceCancel })).toBeNull();
  expect(screen.getByText(en.CashBalanceLockedAfterHandover)).toBeTruthy();
});

test("Arabic: status, labels and money in Arabic with Western digits", () => {
  state.locale = "ar";
  render(<CashBalanceApprovalPanel orgId={orgId} view={view({ latest: latest() })} />);
  expect(screen.getByText(dictionaries.ar.CashBalanceTitle)).toBeTruthy();
  expect(screen.getByText(dictionaries.ar.CashBalanceStatus_PENDING)).toBeTruthy();
  expect(screen.getAllByText("9,999.500 د.أ").length).toBeGreaterThan(0);
});
