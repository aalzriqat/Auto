import { getFunctionName } from "convex/server";
import { useState } from "react";
import * as base from "../dashboard-preview/sample";
export * from "../dashboard-preview/sample";
export { default } from "../dashboard-preview/sample";
export const usePathname = () => "/sample/tasks";
const { params } = base,
  ar = params.get("lang") === "ar",
  state = params.get("state"),
  role = params.get("role");
const date = (offset, hour, min = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.setHours(hour, min, 0, 0);
};
const members = (
  ar
    ? ["ليان خليل", "عمر حسن", "سمر علي"]
    : ["Layan Khalil", "Omar Hasan", "Samar Ali"]
).map((userName, i) => ({
  userName,
  userId: "u" + i,
  roleName: i ? "SALES" : "MANAGER",
}));
const people = (
  ar
    ? [
        "كريم حداد",
        "نور مراد",
        "رنا سالم",
        "يزن فارس",
        "تالا حسين",
        "مالك ناصر",
      ]
    : [
        "Kareem Haddad",
        "Noor Murad",
        "Rana Salem",
        "Yazan Faris",
        "Tala Hussein",
        "Malek Nasser",
      ]
).map((name, i) => ({
  _id: "c" + i,
  firstName: name.split(" ")[0],
  lastName: name.split(" ")[1],
  phone: "+96279000000" + i,
  email: "customer" + i + "@example.org",
  _creationTime: date(-42, 9),
}));
const vehicles = [
  {
    _id: "v1",
    year: 2024,
    make: "Toyota",
    model: "Camry",
    vin: "JT100000000001234",
  },
];
const rows = [
  [
    "Confirm test drive",
    "تأكيد موعد تجربة القيادة",
    0,
    10,
    0,
    0,
    "HIGH",
    "PHONE",
    "Toyota Camry · 2024",
    "تويوتا كامري · 2024",
  ],
  [
    "Follow up on trade-in offer",
    "متابعة عرض الاستبدال",
    -2,
    15,
    1,
    1,
    "HIGH",
    "PHONE",
    "Check whether the revised offer works",
    "التأكد من قبول العرض المعدّل",
  ],
  [
    "Send financing options",
    "إرسال خيارات التمويل",
    0,
    12,
    2,
    2,
    "MEDIUM",
    "EMAIL",
    "Include the bank’s checklist",
    "إرفاق قائمة متطلبات البنك",
  ],
  [
    "Arrange vehicle handover",
    "تنسيق تسليم السيارة",
    1,
    11,
    0,
    3,
    "MEDIUM",
    "PHONE",
    "Confirm collection time",
    "تأكيد وقت الاستلام",
  ],
  [
    "Request insurance documents",
    "طلب وثائق التأمين",
    -1,
    9,
    2,
    4,
    "MEDIUM",
    "EMAIL",
    "Policy copy for registration",
    "نسخة من الوثيقة للتسجيل",
  ],
  [
    "Check showroom inventory",
    "مراجعة مخزون المعرض",
    0,
    16,
    1,
    null,
    "LOW",
    null,
    "Review new arrivals",
    "مراجعة السيارات الجديدة",
  ],
  [
    "Send service records",
    "إرسال سجل الصيانة",
    3,
    14,
    1,
    5,
    "LOW",
    "FAX",
    "Attach inspection report",
    "إرفاق تقرير الفحص",
  ],
  [
    "Verify reservation",
    "التحقق من الحجز",
    0,
    9,
    0,
    2,
    "HIGH",
    "PHONE",
    "",
    "",
    "COMPLETED",
  ],
  [
    "Arrange a second viewing",
    "ترتيب معاينة ثانية",
    -3,
    16,
    2,
    1,
    "LOW",
    "PHONE",
    "",
    "",
    "CANCELLED",
  ],
  [
    "Prepare sales agreement",
    "تجهيز عقد البيع",
    0,
    14,
    0,
    3,
    "HIGH",
    "EMAIL",
    "Review buyer details",
    "تدقيق بيانات المشتري",
  ],
  [
    "Book workshop inspection",
    "حجز موعد فحص في الورشة",
    2,
    9,
    1,
    0,
    "MEDIUM",
    "PHONE",
    "",
    "",
  ],
];
const tasks = rows.map(
  (
    [
      en,
      arabic,
      offset,
      hour,
      u,
      c,
      priority,
      method,
      desc,
      ad,
      status = "PENDING",
    ],
    i,
  ) => ({
    _id: "t" + i,
    _creationTime: date(-6, 9),
    orgId: "sample",
    assignedTo: members[u].userId,
    assigneeName: members[u].userName,
    title: ar ? arabic : en,
    description: ar ? ad : desc,
    dueDate: date(offset, hour, i % 2 ? 30 : 0),
    customerId: people[c]?._id,
    customerName: people[c]
      ? people[c].firstName + " " + people[c].lastName
      : null,
    vehicleId: i === 0 ? "v1" : undefined,
    status,
    priority,
    communicationMethod: method || undefined,
    statusNote:
      i === 8
        ? ar
          ? "اشترى العميل سيارة أخرى"
          : "Customer chose a different car"
        : undefined,
  }),
);
export function usePaginatedQuery(ref, args) {
  const [more, setMore] = useState(false);
  const name = getFunctionName(ref);
  if (args !== "skip" && name === "tasks:list") {
    if (state === "error") throw Error("Synthetic outage");
    const paged = state === "pages" && !more;
    return {
      results: ["empty", "loading"].includes(state)
        ? []
        : paged
          ? tasks.slice(0, 2)
          : tasks,
      status:
        state === "loading"
          ? "LoadingFirstPage"
          : paged
            ? "CanLoadMore"
            : "Exhausted",
      loadMore: (n) => {
        window.batch = n;
        setMore(true);
      },
    };
  }
  if (name === "memberships:list" || name === "customers:list")
    return {
      status: "Exhausted",
      results: name === "memberships:list" ? members : people,
    };
  return base.usePaginatedQuery(ref, args);
}
export function useQuery(ref, args) {
  if (args === "skip") return;
  const name = getFunctionName(ref);
  if (name === "memberships:getMyMembership" && role === "rep")
    return { roleName: "SALES", permissions: ["view:tasks"] };
  if (name === "vehicles:listAll") return vehicles;
  if (name === "tasks:getHistory")
    return ["RESCHEDULE", "CREATE"].map((action, i) => ({
      _id: "h" + i,
      _creationTime: date(-i - 2, 10),
      userName: members[i].userName,
      action,
      details: i
        ? ar
          ? "تم إنشاء المهمة"
          : "Task created"
        : ar
          ? "تم تعديل الموعد"
          : "Due date updated",
      note: i
        ? undefined
        : ar
          ? "طلب العميل موعداً آخر"
          : "Customer requested another time",
    }));
  if (name === "customers:get")
    return people.find((c) => c._id === args.customerId) ?? null;
  if (name === "customers:getRelations")
    return {
      sales: [],
      leads: [],
      quotes: [],
      tasks: tasks
        .filter((t) => t.customerId === args.customerId)
        .map((t) => ({ ...t, assignedUserName: t.assigneeName })),
    };
  return base.useQuery(ref, args);
}
export const useMutation = (ref) => async (args) => {
  (window.calls ??= []).push([getFunctionName(ref), args]);
  if (state === "failure") throw Error("internal sample detail");
};
