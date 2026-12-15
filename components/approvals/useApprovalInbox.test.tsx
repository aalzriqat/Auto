import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import type { CommandIdentity } from "@/hooks/useCommandIdentity";
import type { Access, Item } from "./requests";
import { ApprovalInbox } from "./ApprovalInbox";
import { useApprovalInbox } from "./useApprovalInbox";

const mock = vi.hoisted(() => ({
  mutate: vi.fn(),
  identity: undefined as CommandIdentity | undefined,
  rows: new Map<string, unknown[]>(),
  more: vi.fn(),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) =>
      args === "skip"
        ? undefined
        : getFunctionName(ref) === "deposits:listReceiptBankOptions"
          ? {
              banks: [{ _id: "bank1", currency: "JOD", name: "Bank" }],
              truncated: false,
            }
          : mock.rows.get(getFunctionName(ref)),
    usePaginatedQuery: (ref: never) => ({
      results: mock.rows.get(getFunctionName(ref)),
      status: "Exhausted",
      loadMore: mock.more,
    }),
    useMutation: (ref: never) => (args: unknown) =>
      mock.mutate(getFunctionName(ref), args),
  };
});
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ locale: "en", t: (key: string) => key }),
}));
vi.mock("@/hooks/useCurrency", () => ({
  useCurrency: () => ({ code: "JOD" }),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
// Observe the actual map after the successful row disappears from pending.
vi.mock("@/hooks/useCommandIdentity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/useCommandIdentity")>();
  return {
    useCommandIdentity() {
      return (mock.identity = actual.useCommandIdentity());
    },
  };
});
vi.mock("@/components/payments/PaymentMethodSelect", () => ({
  PaymentMethodSelect: ({
    onValueChange,
  }: {
    onValueChange: (v: string) => void;
  }) => (
    <>
      {["BANK_TRANSFER", "CASH"].map((m) => (
        <button key={m} data-testid={m} onClick={() => onValueChange(m)}>
          {m}
        </button>
      ))}
    </>
  ),
}));
vi.mock(
  "@/components/deposits/DepositReceiptBankPicker",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/deposits/DepositReceiptBankPicker")
    >()),
    DepositReceiptBankPicker: ({
      onChange,
    }: {
      onChange: (v: string) => void;
    }) => (
      <button data-testid="bank1" onClick={() => onChange("bank1")}>
        Bank
      </button>
    ),
  }),
);

const orgId = "org1" as Access["orgId"];
const access = { orgId, approve: true, deposits: true };
const refund = "retainedCreditRefunds:listRetainedCreditRefundApprovalQueue";
const balance = "cashBalanceViews:listCashBalancePendingApprovals";
const payment = {
  _id: "d1",
  currency: "JOD",
  amount: 1520.25,
  customerName: "Dana",
};
const price = {
  _id: "p1" as Id<"profitApprovalRequests">,
  _creationTime: 1,
  createdAt: 1,
  orgId,
  status: "PENDING" as const,
  salespersonName: "Dana",
  salespersonId: "u" as Id<"users">,
  vehicleVin: "VIN",
  vehicleId: "v" as Id<"vehicles">,
  vehicleMakeModel: "Kia",
  listPrice: 8000,
  salePrice: 8300,
  minimumProfit: 600,
  requestedProfit: 300,
};
beforeEach(() => {
  mock.mutate.mockReset().mockResolvedValue(null);
  mock.rows.set("approvals:listPendingApprovals", [price]);
  mock.rows.set("depositRequests:listPending", [payment]);
  mock.rows.set("cashDealCloseout:listPendingNoCostConfirmations", [
    { applicationId: "n1", dealReference: "DL-1", confirmVersion: 4 },
  ]);
  mock.rows.set(refund, [
    {
      _id: "r1",
      amountMinor: 837120,
      currency: "JOD",
      method: "CASH",
      payoutAvailable: true,
    },
  ]);
  mock.rows.set(balance, [
    {
      approvalId: "b1",
      decisionMode: "MAY_DECIDE",
      approvalAvailable: true,
      balanceMinor: 1000,
      invoiceMinor: 2000,
      appliedMinor: 1000,
      currency: "JOD",
    },
  ]);
});
afterEach(cleanup);
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
function review(id: string) {
  render(<ApprovalInbox {...access} />);
  click("review-" + id);
}
function choose(id: string, yes = true) {
  review(id);
  click(
    id.startsWith("deposit")
      ? "deposit-request-" + (yes ? "confirm" : "reject") + "-open"
      : "decision-" + (yes ? "APPROVED" : "REJECTED"),
  );
}
async function submit(id = "commit-decision") {
  await act(async () => {
    click(id);
  });
}
const key = (intent: string) =>
  expect.stringMatching(new RegExp("^" + intent + ":[0-9a-f-]{36}$"));
test.each(["APPROVED", "REJECTED"])("price %s", async (status) => {
  choose("profit-p1", status === "APPROVED");
  await submit();
  expect(mock.mutate.mock.calls).toStrictEqual([
    ["approvals:respondToApproval", { orgId, requestId: "p1", status }],
  ]);
});
const confirm = "deposit-request-confirm-submit";
test.each(["BANK_TRANSFER", "CASH"])("receipt %s", async (method) => {
  choose("deposit-d1");
  click(method);
  const bankAccountId = method === "CASH" ? undefined : "bank1";
  if (bankAccountId) {
    click(confirm);
    expect(mock.mutate).not.toHaveBeenCalled();
    click(bankAccountId);
  }
  await submit(confirm);
  expect(mock.mutate.mock.calls).toStrictEqual([
    [
      "depositRequests:confirm",
      {
        orgId,
        requestId: "d1",
        amount: 1520.25,
        method,
        bankAccountId,
        idempotencyKey: key(
          "confirm-deposit-request:d1:1520[.]25:" +
            method +
            ":" +
            (bankAccountId ?? ""),
        ),
      },
    ],
  ]);
});
test("reject receipt with trimmed reason", async () => {
  choose("deposit-d1", false);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "  No receipt  " },
  });
  await submit("deposit-request-reject-submit");
  expect(mock.mutate.mock.calls).toStrictEqual([
    [
      "depositRequests:reject",
      { orgId, requestId: "d1", reason: "No receipt" },
    ],
  ]);
});
test("no costs uses the confirmation version", async () => {
  choose("cost-n1");
  await submit();
  expect(mock.mutate.mock.calls).toStrictEqual([
    [
      "cashDealCloseout:confirmNoCosts",
      { orgId, applicationId: "n1", expectedVersion: 4 },
    ],
  ]);
});
test.each(["APPROVED", "REJECTED"])("refund %s", async (status) => {
  choose("refund-r1", status === "APPROVED");
  await submit();
  expect(mock.mutate.mock.calls).toStrictEqual([
    [
      "retainedCreditRefunds:respondToRetainedCreditRefund",
      {
        orgId,
        requestId: "r1",
        status,
        idempotencyKey: key("retained-refund-decide:r1:" + status),
      },
    ],
  ]);
});
test.each(["APPROVED", "REJECTED"])("balance %s", async (status) => {
  choose("balance-b1", status === "APPROVED");
  const decisionNotes = status === "REJECTED" ? "Unpaid" : undefined;
  if (decisionNotes)
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: " Unpaid " },
    });
  await submit();
  expect(mock.mutate.mock.calls).toStrictEqual([
    [
      "cashSaleBalanceApprovals:decideBalanceApproval",
      {
        orgId,
        approvalId: "b1",
        status,
        decisionNotes,
        idempotencyKey: key("cash-balance-decide:b1:" + status),
      },
    ],
  ]);
});
const sent = (i: number) => mock.mutate.mock.calls[i][1].idempotencyKey;
test.each([
  ["refund-r1", "retained-refund-decide:r1:APPROVED"],
  ["deposit-d1", "confirm-deposit-request:d1:1520.25:CASH:"],
  ["balance-b1", "cash-balance-decide:b1:APPROVED"],
])("%s retries the same intent and retires on success", async (id, intent) => {
  mock.mutate.mockRejectedValueOnce(new Error("offline"));
  choose(id);
  if (id === "deposit-d1") click("CASH");
  const button = id === "deposit-d1" ? confirm : undefined;
  await submit(button);
  expect(mock.identity!.for(intent)).toBe(sent(0));
  await submit(button);
  expect(mock.mutate.mock.calls[1]).toStrictEqual(mock.mutate.mock.calls[0]);
  expect(mock.identity!.for(intent)).not.toBe(sent(1));
});
test("balance network failure freezes decision and notes until a Convex refusal retires the key", async () => {
  mock.mutate
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new ConvexError("refused"));
  choose("balance-b1", false);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Wait" } });
  await submit();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  click("review-balance-b1");
  expect(screen.getByRole("textbox")).toMatchObject({
    readOnly: true,
    value: "Wait",
  });
  expect(screen.queryByTestId("decision-APPROVED")).toBeNull();
  await submit();
  expect(sent(1)).toBe(sent(0));
  expect(screen.getByRole("textbox")).toMatchObject({ readOnly: false });
  await submit();
  expect(sent(2)).not.toBe(sent(1));
});
test.each([
  [balance, "balance-b1", { decisionMode: "OWN_REQUEST" }],
  [balance, "balance-b1", { decisionMode: "UNRECOGNIZED" }],
  [balance, "balance-b1", { approvalAvailable: false }],
  [refund, "refund-r1", { requestedByMe: true }],
  [refund, "refund-r1", { payoutAvailable: false }],
] as const)("%s %j %j cannot approve", (source, id, flags) => {
  Object.assign(mock.rows.get(source)![0] as object, flags);
  render(<ApprovalInbox {...access} />);
  if (source === balance && "decisionMode" in flags) {
    expect(screen.queryByTestId("review-" + id)).toBeNull();
  } else click("review-" + id);
  const approve = screen.queryByTestId("decision-APPROVED");
  if (approve) fireEvent.click(approve);
  if (screen.queryByTestId("commit-decision")) click("commit-decision");
  expect(approve === null || (approve as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(mock.mutate).not.toHaveBeenCalled();
});
test.each(["blocked", "paused"])(
  "commit refuses an active %s approval",
  async (flag) => {
    const { result } = renderHook(() => useApprovalInbox(access));
    const item = {
      kind: "profit",
      id: "test",
      title: "test",
      row: price,
      [flag]: "Unavailable",
    } as Item;
    act(() => {
      result.current.publish("profit", { items: [item] });
      result.current.open(item);
    });
    expect(result.current.active).toBe(item);
    await act(() => result.current.commit(item, "APPROVED", { note: "" }));
    expect(mock.mutate).not.toHaveBeenCalled();
  },
);
// Supply a mismatched batch so subscription filtering cannot mask a missing commit guard.
test.each(["deposit", "profit"] as const)(
  "commit independently requires %s permission",
  async (kind) => {
    const approve = kind === "deposit";
    const { result } = renderHook(() =>
      useApprovalInbox({ orgId, approve, deposits: !approve }),
    );
    const item = {
      kind,
      id: "test",
      title: "test",
      row: approve ? payment : price,
    } as Item;
    act(() => {
      result.current.publish(approve ? "profit" : "deposit", { items: [item] });
      result.current.open(item);
    });
    expect(result.current.active).toBe(item);
    await act(() =>
      result.current.commit(item, "APPROVED", { note: "", method: "CASH" }),
    );
    expect(mock.mutate).not.toHaveBeenCalled();
  },
);
