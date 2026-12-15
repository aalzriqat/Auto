import { getFunctionName } from "convex/server";
import * as base from "../dashboard-preview/sample";
export * from "../dashboard-preview/sample";
export { default } from "../dashboard-preview/sample";
export const usePathname = () => "/sample/payroll";
const { params } = base;
const state = params.get("state"),
  empty = state === "empty",
  ar = params.get("lang") === "ar";
const names = ar
  ? ["ليان خليل", "عمر حسن", "سمر علي", "يزن عمر", "نور الخطيب", "خالد مراد"]
  : [
      "Layan Khalil",
      "Omar Hasan",
      "Samar Ali",
      "Yazan Omar",
      "Noor Khatib",
      "Khaled Murad",
    ];
const members = names.map((userName, i) => ({ userName, userId: "u" + i }));
const items = [
  [1200, 350, 100, 1450],
  [900, 225, 0, 1125],
  [850, 0, 0, 850],
  [750, 300, 50, 1000],
  [950, 0, 0, 950],
  [800, 125, 0, 925],
].map(([baseSalary, commission, advanceDeduction, net], i) => ({
  ...members[i],
  _id: "p" + i,
  baseSalary,
  commission,
  advanceDeduction,
  net,
}));
const runs = [
  [
    12,
    state === "approved"
      ? "APPROVED"
      : state === "drift"
        ? "NEEDS_REAPPROVAL"
        : "DRAFT",
    6450,
    6300,
  ],
  [11, "PAID", 6820, 6620],
  [10, "PAID", 6100, 6100],
  [9, "PAID", 6300, 5950],
  [8, "CANCELLED", 5800, 5700],
  [8, "PAID", 6025, 5925],
].map(([periodMonth, status, totalGross, totalNet], i) => ({
  _id: "r" + i,
  periodMonth,
  periodYear: 2026,
  status,
  totalGross,
  totalNet,
}));
export function useQuery(ref, args) {
  const name = getFunctionName(ref);
  if (args === "skip") return;
  if (name === "memberships:getMyMembership" && params.get("role") === "reader")
    return { permissions: ["view:payroll"], roleName: "ACCOUNTANT" };
  if (name === "payroll:listRuns" && state === "error")
    throw Error("Sample outage");
  if (state === "loading" && name.startsWith("payroll:")) return;
  switch (name) {
    case "payroll:listRuns":
      return empty ? [] : runs;
    case "payroll:listRunItems":
      return args.runId === "r0" ? items : [];
    case "payroll:listCompensation":
      return empty
        ? []
        : items.map(({ userId, baseSalary }) => ({
            userId,
            monthlySalary: baseSalary,
          }));
    case "payroll:listAdvances":
      return empty
        ? []
        : [
            [0, 250, 100],
            [3, 50, 50],
            [4, 125, 0],
          ].map(([i, amount, outstanding]) => ({
            ...members[i],
            _id: "a" + i,
            amount,
            outstanding,
            status: outstanding ? "OUTSTANDING" : "RECOVERED",
          }));
    case "payroll:listPayrollBankOptions":
      return {
        banks: [
          {
            _id: "bank1",
            name: ar ? "البنك العربي" : "Arab Bank",
            currency: "JOD",
          },
          {
            _id: "bank2",
            name: ar ? "بنك الاتحاد" : "Bank al Etihad",
            currency: "JOD",
          },
        ],
        truncated: false,
      };
    case "commissionHolds:listHeldCommissions":
      return {
        held: empty
          ? []
          : [
              {
                saleId: "s1",
                salespersonId: "u0",
                salespersonName: names[0],
                saleDate: Date.UTC(2026, 11, 10),
                commissionMinor: 125500,
                currency: "JOD",
                reason: "INVOICE_UNSETTLED",
                invoiceOutstandingMinor: 4000250,
              },
            ],
        truncated: false,
      };
    default:
      return base.useQuery(ref, args);
  }
}
export function usePaginatedQuery(ref, args) {
  if (getFunctionName(ref) === "memberships:list")
    return { results: empty ? [] : members, status: "Exhausted" };
  return base.usePaginatedQuery(ref, args);
}
export const useMutation = (ref) => async (args) => {
  (window.previewCalls ??= []).push([getFunctionName(ref), args]);
  throw Error("Read-only preview");
};
