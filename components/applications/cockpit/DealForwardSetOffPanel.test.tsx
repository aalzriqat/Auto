/**
 * SCRUM-1068 (ADR 2026-12-08, D2, D6, D11, D13): the deal screen's set-off section and the receipt figure after a
 * set-off. Real components, real EN/AR dictionaries; only the Convex client, the toast and the language hook are
 * replaced. The doors stay the real block, so these pin what is drawn and what is sent, not who may act.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { toast } from "@/components/ui/sonner";

const language = vi.hoisted(() => ({ locale: "en" as "en" | "ar" }));
const doors = vi.hoisted(() => ({
  request: vi.fn(),
  approve: vi.fn(),
  cancel: vi.fn(),
}));

function translate(key: string): string {
  return (dictionaries[language.locale] as Record<string, string>)[key] ?? key;
}

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: translate, isRtl: language.locale === "ar", locale: language.locale }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useCommandIdentity", () => ({
  useCommandIdentity: () => ({ for: (intent: string) => `key:${intent}`, retire: () => {} }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (name.endsWith(":requestFinanceCompanyForwardSetOff")) return doors.request;
      if (name.endsWith(":approveFinanceCompanyForwardSetOff")) return doors.approve;
      if (name.endsWith(":cancelFinanceCompanyForwardSetOffRequest")) return doors.cancel;
      throw new Error(`unexpected mutation ${name}`);
    },
  };
});

import { DealForwardSetOffSection } from "./DealForwardSetOffSection";
import { DealForwardSetOffPanel, type DealForwardSetOffPanelProps } from "./DealForwardSetOffPanel";
import { DisbursementConfirmationDialog } from "../DisbursementConfirmationDialog";
import { DealCockpitHeader } from "./DealCockpitHeader";
import type { SetOffCockpitFacts, PendingForwardSetOff } from "./forwardSetOffFigures";

const ORG = "org_1" as Id<"organizations">;
const APP = "app_1" as Id<"financeApplications">;
const F = 1_200_000;
const G = 11_900_000;
const money = (minor: number) => `${(minor / 1000).toLocaleString("en-US")} JOD`;

function dueDeal(overrides: Partial<NonNullable<SetOffCockpitFacts["forward"]>> = {}): SetOffCockpitFacts & { applicationId: Id<"financeApplications"> } {
  return {
    applicationId: APP,
    status: "CLOSED",
    forward: { applies: true, state: "DUE", planV2: true, mayRecord: true, transferConfirmed: false, financeReceiptDueMinor: G, ...overrides },
    money: { forward: { dueMinor: F } },
    pendingForwardSetOff: null,
  };
}

function pendingRequest(overrides: Partial<PendingForwardSetOff> = {}): PendingForwardSetOff {
  return {
    requestId: "req_1" as Id<"financeCompanyForwardSetOffRequests">,
    amountMinor: F,
    currency: "JOD",
    adviceReference: "ADV-77",
    reason: "net-funding",
    requestedByName: "Sami",
    requestedAt: Date.UTC(2026, 11, 8, 9, 30),
    viewerIsRequester: false,
    viewerMayApprove: true,
    ...overrides,
  };
}

function renderSection(deal: SetOffCockpitFacts & { applicationId: Id<"financeApplications"> }) {
  return render(<DealForwardSetOffSection orgId={ORG} deal={deal} money={money} t={translate} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  language.locale = "en";
});

describe("SCRUM-1068 set-off section", () => {
  test("SCRUM-1068: the set-off request is offered on a closed deal whose payment to the finance company is due", async () => {
    doors.request.mockResolvedValue("req_new");
    renderSection(dueDeal());
    fireEvent.click(screen.getByTestId("deal-set-off-request"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("set-off-request-purchase").textContent).toContain("11,900 JOD");
    expect(within(dialog).getByTestId("set-off-request-forward").textContent).toContain("1,200 JOD");
    expect(within(dialog).getByTestId("set-off-request-net").textContent).toContain("10,700 JOD");

    fireEvent.change(within(dialog).getByLabelText("Settlement advice reference"), { target: { value: " ADV-77 " } });
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "net funding" } });
    fireEvent.click(within(dialog).getByTestId("deal-set-off-request-confirm"));
    await waitFor(() => expect(doors.request).toHaveBeenCalledTimes(1));
    expect(doors.request).toHaveBeenCalledWith({
      orgId: ORG,
      applicationId: APP,
      expectedAmountMinor: F,
      adviceReference: "ADV-77",
      reason: "net funding",
      idempotencyKey: `key:forward-set-off-request:${APP}:${F}:ADV-77:net funding`,
    });
  });

  test("nothing is offered without the doors' permission pair, while a request is pending, or when F is not below G", () => {
    renderSection(dueDeal({ mayRecord: false }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
    cleanup();
    renderSection(dueDeal({ financeReceiptDueMinor: F }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
    cleanup();
    renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest() });
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
    expect(screen.getByTestId("deal-set-off-pending")).toBeTruthy();
  });

  test("SCRUM-1122: no set-off is offered once the finance company's payment is confirmed", () => {
    renderSection(dueDeal());
    expect(screen.getByTestId("deal-set-off-offer")).toBeTruthy();
    cleanup();
    // The server refuses it too (FORWARD_SET_OFF_DISBURSED); the screen must not offer a request it will refuse.
    renderSection(dueDeal({ transferConfirmed: true }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
  });

  test("SCRUM-1122: no set-off is offered on a deal whose forward plan predates version 2", () => {
    renderSection(dueDeal());
    expect(screen.getByTestId("deal-set-off-offer")).toBeTruthy();
    cleanup();
    // The server refuses it too (FORWARD_SET_OFF_PLAN_UNSUPPORTED).
    renderSection(dueDeal({ planV2: false }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
  });

  test("SCRUM-1068: approve is hidden for the requester, who may still cancel", () => {
    renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest({ viewerIsRequester: true, viewerMayApprove: false }) });
    const strip = screen.getByTestId("deal-set-off-pending");
    expect(within(strip).queryByTestId("deal-set-off-approve")).toBeNull();
    expect(within(strip).getByTestId("deal-set-off-cancel")).toBeTruthy();
    expect(within(strip).getByTestId("deal-set-off-approver-note").textContent).toBe(
      "You requested this set-off, so a different person approves it.",
    );
    expect(within(strip).getByText("Sami")).toBeTruthy();
    expect(within(strip).getByText("ADV-77")).toBeTruthy();
  });

  test("a second person approves the amount the request carries", async () => {
    doors.approve.mockResolvedValue({});
    renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest() });
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));
    await waitFor(() => expect(doors.approve).toHaveBeenCalledWith({ orgId: ORG, requestId: "req_1", expectedAmountMinor: F }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("SCRUM-1068: the server's refusal is shown in the dialog, in Arabic too", async () => {
    language.locale = "ar";
    doors.approve.mockRejectedValue(
      new ConvexError({ code: "FORWARD_SET_OFF_SECOND_PERSON", message: "A set-off must be approved by a different person." }),
    );
    renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest() });
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(translate("ServerError_FORWARD_SET_OFF_SECOND_PERSON"));
    expect(alert.textContent).not.toBe("ServerError_FORWARD_SET_OFF_SECOND_PERSON");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("SCRUM-1122: a refusal that arrives after its request was replaced is shown as a toast, translated by its code", async () => {
    language.locale = "ar";
    let refuse: (error: unknown) => void = () => {};
    doors.approve.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    const view = renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest() });
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));

    const next = { ...dueDeal(), pendingForwardSetOff: pendingRequest({ requestId: "req_2" as Id<"financeCompanyForwardSetOffRequests"> }) };
    view.rerender(<DealForwardSetOffSection orgId={ORG} deal={next} money={money} t={translate} />);
    await act(async () => refuse(new ConvexError({ code: "FORWARD_SET_OFF_SECOND_PERSON", message: "A set-off must be approved by a different person." })));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe(translate("ServerError_FORWARD_SET_OFF_SECOND_PERSON"));
    expect(translate("ServerError_FORWARD_SET_OFF_SECOND_PERSON")).not.toBe("ServerError_FORWARD_SET_OFF_SECOND_PERSON");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("SCRUM-1122: the cash-payment reasons name the request's own cancel action, in English and Arabic", () => {
    const en = dictionaries.en as Record<string, string>;
    const ar = dictionaries.ar as Record<string, string>;
    for (const key of ["ForwardSetOffPendingReason", "ForwardSetOffPendingRequesterReason"]) {
      expect(en[key], key).toMatch(/cancel the request/i);
      expect(en[key], key).not.toMatch(/withdraw/i);
      expect(ar[key], key).toContain(ar.SetOffCancelAction);
    }
    expect(en.ForwardSetOffPendingRequesterReason).toMatch(/another person/i);
  });

  test("cancel withdraws the pending request by its id", async () => {
    doors.cancel.mockResolvedValue(null);
    renderSection({ ...dueDeal(), pendingForwardSetOff: pendingRequest({ viewerMayApprove: false, viewerIsRequester: true }) });
    fireEvent.click(screen.getByTestId("deal-set-off-cancel"));
    fireEvent.click(await screen.findByTestId("deal-set-off-cancel-confirm"));
    await waitFor(() => expect(doors.cancel).toHaveBeenCalledWith({ orgId: ORG, requestId: "req_1" }));
  });

  test("a set-off on the books says no cash moved and what the company still owes", () => {
    renderSection({
      ...dueDeal({ state: "SETTLED", onBooksMethod: "SET_OFF", financeReceiptDueMinor: G - F }),
    });
    expect(screen.getByTestId("set-off-on-books-amount").textContent).toContain("1,200 JOD");
    expect(screen.getByTestId("set-off-on-books-due").textContent).toContain("10,700 JOD");
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
  });

  test("SCRUM-1068: once the receipt is confirmed, the set-off strip says it was received, never still due", () => {
    renderSection({
      ...dueDeal({ state: "SETTLED", onBooksMethod: "SET_OFF", transferConfirmed: true, financeReceiptDueMinor: G - F }),
    });
    expect(screen.getByTestId("set-off-on-books-amount").textContent).toContain("1,200 JOD");
    expect(screen.queryByTestId("set-off-on-books-due")).toBeNull();
    const received = screen.getByTestId("set-off-on-books-received");
    expect(received.textContent).toContain("Received from the finance company");
    expect(received.textContent).toContain("10,700 JOD");
  });
});

describe("SCRUM-1068 set-off dialog follows what it acts on", () => {
  const panelProps = (over: Partial<DealForwardSetOffPanelProps>): DealForwardSetOffPanelProps => ({
    offer: null,
    pending: null,
    onBooks: null,
    money,
    formatMoment: () => "8 Dec 2026, 09:30",
    t: translate,
    onRequest: async () => null,
    onApprove: async () => "refused",
    onCancel: async () => null,
    ...over,
  });

  test("SCRUM-1068: a dialog whose request is withdrawn does not reopen by itself for the next request, and drops its refusal", async () => {
    const first = { request: pendingRequest(), purchaseMinor: G };
    const view = render(<DealForwardSetOffPanel {...panelProps({ pending: first })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));
    expect((await screen.findByRole("alert")).textContent).toBe("refused");

    view.rerender(<DealForwardSetOffPanel {...panelProps({ pending: null })} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const second = { request: pendingRequest({ requestId: "req_2" as Id<"financeCompanyForwardSetOffRequests"> }), purchaseMinor: G };
    view.rerender(<DealForwardSetOffPanel {...panelProps({ pending: second })} />);
    expect(screen.getByTestId("deal-set-off-pending")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("SCRUM-1122: a refusal that arrives after its request was replaced never shows in the next request's dialog", async () => {
    let settle: (refusal: string | null) => void = () => {};
    const onApprove = () => new Promise<string | null>((resolve) => { settle = resolve; });
    const first = { request: pendingRequest(), purchaseMinor: G };
    const view = render(<DealForwardSetOffPanel {...panelProps({ pending: first, onApprove })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));

    // The server serves another request while the first approval is still in flight; then that approval is refused.
    const second = { request: pendingRequest({ requestId: "req_2" as Id<"financeCompanyForwardSetOffRequests"> }), purchaseMinor: G };
    view.rerender(<DealForwardSetOffPanel {...panelProps({ pending: second, onApprove })} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => settle("late refusal of req_1"));

    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).queryByText("late refusal of req_1")).toBeNull();
  });

  test("SCRUM-1122: a refusal for a request that left and came back is not shown when its dialog is opened again", async () => {
    let settle: (refusal: string | null) => void = () => {};
    const onApprove = () => new Promise<string | null>((resolve) => { settle = resolve; });
    const first = { request: pendingRequest(), purchaseMinor: G };
    const view = render(<DealForwardSetOffPanel {...panelProps({ pending: first, onApprove })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));

    // req_1 -> none -> req_1: the subject is the same again when the refusal settles.
    view.rerender(<DealForwardSetOffPanel {...panelProps({ pending: null, onApprove })} />);
    view.rerender(<DealForwardSetOffPanel {...panelProps({ pending: first, onApprove })} />);
    await act(async () => settle("refusal from before"));

    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  test("SCRUM-1068: a request draft is dropped when the offer it was written for is replaced", async () => {
    const offer = { forwardDueMinor: F, purchaseMinor: G, receiptAfterMinor: G - F };
    const view = render(<DealForwardSetOffPanel {...panelProps({ offer })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-request"));
    fireEvent.change(await screen.findByLabelText("Settlement advice reference"), { target: { value: "ADV-77" } });

    view.rerender(<DealForwardSetOffPanel {...panelProps({ offer: { ...offer, forwardDueMinor: 1_300_000, receiptAfterMinor: G - 1_300_000 } })} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("deal-set-off-request"));
    expect(((await screen.findByLabelText("Settlement advice reference")) as HTMLInputElement).value).toBe("");
  });
});

describe("SCRUM-1068 D6 receipt dialog", () => {
  test("SCRUM-1068: the confirm dialog states G - F and what it is made of", () => {
    render(
      <DisbursementConfirmationDialog
        open
        withTrigger={false}
        disabled={false}
        submitting={false}
        amountLabel="10,700 JOD"
        setOff={{ grossLabel: "11,900 JOD", setOffLabel: "1,200 JOD" }}
        t={translate}
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />,
    );
    const amount = screen.getByTestId("disbursement-amount");
    expect(amount.textContent).toContain("Due from the finance company");
    expect(amount.textContent).toContain("10,700 JOD");
    const breakdown = screen.getByTestId("disbursement-set-off");
    expect(breakdown.textContent).toContain("11,900 JOD");
    expect(breakdown.textContent).toContain("1,200 JOD");
  });
});

describe("SCRUM-1068 D11 forward correction", () => {
  test("a set-off on the books offers only its void, never 'report returned'", () => {
    render(
      <DealCockpitHeader
        deal={{ applicationId: APP, dealRef: "D-000024", status: "CLOSED", stages: [] }}
        dealNumberLabel="D-000024"
        ownerLabel={undefined}
        updatedLabel="now"
        forwardCorrection={{ canVoid: true, setOff: true, open: null, submitting: false, onOpen: () => {}, onClose: () => {}, onConfirm: () => {} }}
        t={translate}
      />,
    );
    expect(screen.getByTestId("deal-forward-void").textContent).toBe("Void the set-off");
    expect(screen.queryByTestId("deal-forward-returned")).toBeNull();
  });
});
