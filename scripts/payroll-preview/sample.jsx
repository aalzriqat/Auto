import { getFunctionName } from "convex/server";
import * as base from "../dashboard-preview/sample";
export * from "../dashboard-preview/sample";
export { default } from "../dashboard-preview/sample";
export const usePathname = () => "/sample/payroll";
const { params } = base;
const state = params.get("state"),
  empty = state === "empty",
  ar = params.get("lang") === "ar";
const slip = params.get("slip");
const runId = slip ? "j97k2gp4tn7cqx1h89ev3mf5ys" : "r0";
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
const members = names.map((userName, i) => ({
  userName,
  userId: "u" + i,
  roleName: ar ? "مندوب مبيعات" : "Sales representative",
}));
const items = [
  [1200, 350, 100, 1450],
  [900, 225, 0, 1125],
  [850, 0, 0, 850],
  [750, 300, 50, 1000],
  [950, 0, 0, 950],
  [800, 125, 0, 925],
].map(([baseSalary, commission, advanceDeduction, net], i) => ({
  ...members[i],
  orgId: slip === "outsider" ? "other" : "sample",
  runId: slip === "wrong-run" ? "other" : runId,
  currency: "JOD",
  gross: slip === "probe" ? 891.234 : [1550, 1125, 850, 1050, 950, 925][i],
  otherEarningsMinor: slip === "probe" ? 1234 : 0,
  otherDeductionMinor: slip === "probe" ? 2345 : 0,
  _id: "p" + i,
  baseSalary,
  commission,
  advanceDeduction,
  net,
}));
const runs = [
  [
    12,
    state === "paid"
      ? "PAID"
      : state === "approved"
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
  _id: i === 0 ? runId : "r" + i,
  orgId: slip === "foreign" ? "other" : "sample",
  currency: "JOD",
  ...(status === "PAID"
    ? {
        paidAt: Date.UTC(2026, 11, 31, 12),
        paidMethod: "BANK_TRANSFER",
        paidBankAccountId: "bank1",
      }
    : {}),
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
  if (slip && name === "orgSettings:get")
    return params.get("role") === "reader"
      ? null
      : {
          orgId: "sample",
          currency: "JOD",
          currencySymbol: "د.أ",
          legalCompanyName: ar
            ? "شركة بلوم لتجارة السيارات"
            : "Bloom Automotive Trading LLC",
          dealershipName: ar ? "بلوم للسيارات" : "Bloom Cars",
          dealershipAddress: ar
            ? "شارع مكة، عمّان، الأردن"
            : "Mecca Street, Amman, Jordan",
          dealershipPhone: "+962 6 555 0100",
        };
  if (slip && name === "orgSettings:getLogoUrl")
    return params.get("role") === "reader"
      ? null
      : "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="16" fill="#172554"/><path fill="#5eead4" d="M13 14Q51 12 31 31Q12 51 13 14M51 50Q13 52 33 33Q52 13 51 50"/><path fill="white" d="M51 14Q52 32 34 30Q32 12 51 14M13 50Q12 32 30 34Q32 52 13 50"/></svg>',
          );
  switch (name) {
    case "payroll:listRuns":
      return empty || state === "ready" ? [] : runs;
    case "payroll:listRunItems":
      return args.runId === runId ? items : [];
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
