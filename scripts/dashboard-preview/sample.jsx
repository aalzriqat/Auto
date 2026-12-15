import { getFunctionName } from "convex/server";
import { PERMISSIONS } from "@/convex/utils/permissions";

export const params = new URLSearchParams(location.search);
const state = params.get("state");
const role = params.get("role") || "OWNER";
const full = Object.values(PERMISSIONS);
const permissions =
  role === "REPORTS"
    ? ["view:reports"]
    : role === "LIMITED"
      ? ["view:leads"]
      : role === "MANAGER"
        ? [
            "view:reports",
            "view:sales",
            "view:vehicles",
            "view:leads",
            "view:finance",
          ]
        : full;
const ar = params.get("lang") === "ar";
const banks = [
  {
    id: "a",
    name: ar ? "البنك العربي" : "Arab Bank",
    currency: "JOD",
    balanceMinor: 62850500,
    active: true,
  },
  {
    id: "b",
    name: ar ? "بنك الاتحاد" : "Bank al Etihad",
    currency: "JOD",
    balanceMinor: 25830000,
    active: true,
  },
];
const names = ar
  ? ["ليان خليل", "عمر حسن", "سمر علي", "يزن عمر"]
  : ["Layan Khalil", "Omar Hasan", "Samar Ali", "Yazan Omar"];
const leads = names.map((customerName, i) => ({
  _id: String(i),
  customerName,
  stage: ["NEW", "CONTACTED", "INTERESTED", "RESERVED"][i],
  source: ["Website", "Instagram", "Facebook", "Website"][i],
  vehicleSummary: [
    "Kia Sportage",
    "BMW 320i",
    "Hyundai Tucson",
    "Toyota Camry",
  ][i],
  phone: "+962 79 000 000" + i,
  _creationTime: Date.UTC(2026, 11, 15 - i),
}));
const windows = {
  MONTH: [
    322000,
    19,
    [
      12500, 18000, 9500, 24000, 17500, 11000, 28000, 15500, 22000, 13000,
      25500, 31000, 14500, 21000, 35000, 24000,
    ],
    [
      "Nov 16",
      "Nov 18",
      "Nov 19",
      "Nov 21",
      "Nov 23",
      "Nov 25",
      "Nov 26",
      "Nov 29",
      "Dec 1",
      "Dec 3",
      "Dec 5",
      "Dec 7",
      "Dec 8",
      "Dec 11",
      "Dec 13",
      "Dec 15",
    ],
  ],
  DAY: [24000, 2, [10500, 13500], ["10 AM", "2 PM"]],
  YEAR: [
    1320000,
    78,
    [
      94000, 82000, 116000, 75000, 135000, 128000, 90000, 106000, 119000, 96000,
      148000, 131000,
    ],
    "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec"
      .split(" ")
      .map((m) => m + " 2026"),
  ],
  ALL_TIME: [
    1450000,
    86,
    [
      130000, 94000, 82000, 116000, 75000, 135000, 128000, 90000, 106000,
      119000, 96000, 148000, 131000,
    ],
    [
      "Dec 2025",
      ..."Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec"
        .split(" ")
        .map((m) => m + " 2026"),
    ],
  ],
};
const empty = state === "empty";
function stats(range) {
  const [volume, sold, values, labels] = windows[range];
  const withheld = state === "cap";
  return {
    salesThisMonth: withheld ? null : empty ? 0 : sold,
    salesVolumeThisMonth: withheld ? null : empty ? 0 : volume,
    salesVolumeBasis:
      role === "MANAGER" ? "GROSS_TRANSACTION_VALUE" : "ACCOUNTING_TURNOVER",
    salesTrend: empty
      ? []
      : values.map((Revenue, i) => ({
          name: labels[i],
          Revenue: withheld ? null : Revenue,
        })),
    truncated: { turnover: state === "partial" || withheld },
    topPerformer: empty ? null : { name: names[0] },
    teamMembers: 8,
    teamTasks: [
      { name: names[1], completed: 7 },
      { name: names[2], completed: 5 },
    ],
    activeVehicles: empty ? 0 : 48,
    availableVehicles: empty ? 0 : 39,
    reservedVehicles: empty ? 0 : 9,
    totalLeads: empty ? 0 : 108,
    activeLeads: empty ? 0 : 64,
    leadsByStage: empty
      ? {
          NEW: 0,
          CONTACTED: 0,
          INTERESTED: 0,
          TEST_DRIVE: 0,
          NEGOTIATION: 0,
          RESERVED: 0,
        }
      : {
          NEW: 18,
          CONTACTED: 15,
          INTERESTED: 12,
          TEST_DRIVE: 8,
          NEGOTIATION: 7,
          RESERVED: 4,
        },
  };
}
export function useQuery(ref, args) {
  if (args === "skip") return;
  const name = getFunctionName(ref);
  performance.mark(name);
  if (name === "memberships:getMyMembership")
    return { roleName: role, isSystemOwnerRole: role === "OWNER", permissions };
  if (name === "orgSettings:get")
    return { currency: "JOD", currencySymbol: "د.أ" };
  if (state === "loading") return;
  if (state === "error" && name === "dashboard:stats")
    throw Error("Sample outage");
  if (state === "missing" && name === "dashboard:stats") return {};
  switch (name) {
    case "dashboard:stats":
      return stats(args.timeRange);
    case "dashboard:todayForRole":
      return {
        currency: "JOD",
        truncated: state === "cap",
        overdueReceivables: {
          count: empty ? 0 : 3,
          amount: empty ? 0 : 4875.25,
        },
        collectionsDueToday: { count: empty ? 0 : 6, amount: empty ? 0 : 8250 },
        chequesDueThisWeek: {
          count: empty ? 0 : 4,
          amount: empty ? 0 : 3920.5,
        },
      };
    case "dashboard:dataQualityStats":
      return {
        customersMissingPhone: empty ? 0 : 4,
        customersMissingEmail: empty ? 0 : 12,
        vehiclesWithVinWarning: empty ? 0 : 2,
      };
    case "vehicles:getAgingBuckets":
      return ["0-30", "31-60", "61-90", "90+"].map((bucket, i) => ({
        bucket,
        count: empty ? 0 : [16, 11, 7, 5][i],
        avgDays: [14, 43, 72, 109][i],
      }));
    case "dashboardLiquidity:liquidity":
      return {
        cashAndBankTotals: [
          { currency: "JOD", balanceMinor: empty ? 0 : 107101000 },
        ],
        cash: [{ currency: "JOD", balanceMinor: empty ? 0 : 18420500 }],
        bankTotals: empty ? [] : [{ currency: "JOD", balanceMinor: 88680500 }],
        banks: empty ? [] : banks,
      };
    case "notifications:list":
      return [];
    case "organizations:listMine":
      return [{ _id: "sample", name: ar ? "سيارات بلوم" : "Bloom Cars" }];
    case "subscriptions:getMySubscription":
      return { planDetails: { name: "Pro", nameAr: "احترافي" } };
    case "approvals:countPending":
      return 3;
    default:
      return null;
  }
}
export function usePaginatedQuery(ref, args) {
  if (args !== "skip") performance.mark(getFunctionName(ref));
  return {
    results:
      empty || args === "skip" || getFunctionName(ref) === "changelog:list"
        ? []
        : getFunctionName(ref) === "leads:list"
          ? leads
          : banks,
    status: "Exhausted",
  };
}
export const useOrg = () => ({ activeOrgId: "sample" });
export const usePathname = () => "/sample/dashboard";
export const useRouter = () => ({ push: openSample, replace: openSample });
export function openSample(path) {
  const dialog = document.querySelector("dialog");
  dialog.querySelector("bdi").textContent = path;
  dialog.showModal();
}
export function Link({ href, children, onClick, ...props }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(e) => {
        e.preventDefault();
        onClick?.(e);
        openSample(href);
      }}
    >
      {children}
    </a>
  );
}
export function Image({ alt, src, className }) {
  // The static preview runs without a Next image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={"." + src} className={className} alt={alt} />;
}
export function captureException() {}

export const useMutation = () => () => {
  throw new Error("Read-only preview");
};
export const MESSENGER_TRIGGER_ID = "messages";
export const useMessenger = () => ({
  toggleList: () => openSample("/sample/messages"),
  isListOpen: false,
});
export function openFeedbackPanel() {
  openSample("/sample/feedback");
}
export function UserButton() {
  return (
    <button
      aria-label={ar ? "تبديل المظهر" : "Toggle theme"}
      className="size-8 rounded-full bg-indigo-100 text-xs font-bold text-indigo-900"
      onClick={() => {
        params.set(
          "theme",
          document.documentElement.classList.contains("dark")
            ? "light"
            : "dark",
        );
        params.set("lang", document.documentElement.lang);
        location.search = params.toString();
      }}
    >
      LK
    </button>
  );
}
export default function SearchModal() {
  return null;
}
