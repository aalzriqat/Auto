import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { newContainedContext } from "../containedContext";

/**
 * SCRUM-831: the manager's customer-credit refund approvals on the Approvals inbox
 * (queue rows and the Review dialog that holds the decision), painted. EN and AR x 390px and 1280px, under the permission sets of the
 * shipped default MANAGER and ACCOUNTANT role templates.
 *
 * jsdom proves the wiring; it cannot prove the rows fit a phone, that the paused
 * Approve action LOOKS disabled beside its reason, or that the row mirrors under
 * RTL. The markup comes from
 * `components/accounting/RefundApprovalQueueVisualFixture.test.tsx` (the real
 * Approvals page and queue, real dictionaries) and is painted under the app's own
 * compiled `globals.css`.
 *
 * Asserted (oracle-independent): the hand-written EN/AR literals below paint; each
 * action is disabled, enabled or absent as the state demands and sits inside the
 * viewport; the page never scrolls sideways; the computed direction is the one
 * asked for. A screenshot per combination goes to `test-results/refund-approval-visual/`.
 *
 * Limits (a STATIC bridge, not a signed-in session): Next fonts are not loaded,
 * the app shell is not reproduced, and Convex/Clerk are stubbed in the fixture.
 */

const ROOT = resolve(__dirname, "../..");
const OUT_DIR = resolve(ROOT, "test-results/refund-approval-visual");
const FIXTURES = resolve(OUT_DIR, "fixtures");

const LOCALES = ["en", "ar"] as const;
type Locale = (typeof LOCALES)[number];
const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 900 },
] as const;

/** Hand-written literals (lib/i18n/domains/sales/*, common.ts): independent of the render. */
const LITERAL = {
  kind: { en: "Credit refund", ar: "ردّ رصيد" },
  cashKind: { en: "No-cost confirmation", ar: "تأكيد عدم وجود مصاريف" },
  cashDeclaration: {
    en: "Confirm that the dealership has no costs on this cash deal. Check the deal reference first.",
    ar: "تأكيد عدم تحمّل المعرض أي مصاريف في هذه الصفقة النقدية. تحقّق من رقم الصفقة أولاً.",
  },
  cashReference: { en: "D-001042", ar: "D-001042" },
  cashLoadFailed: {
    en: "Confirmations could not be loaded. After the deal records are corrected, reload this page.",
    ar: "تعذّر تحميل التأكيدات. أعد تحميل هذه الصفحة بعد تصحيح سجلات الصفقة.",
  },
  loading: { en: "Loading...", ar: "جاري التحميل..." },
  empty: { en: "No pending approvals", ar: "لا توجد موافقات معلقة" },
  own: {
    en: "You requested this refund, so a different approver must decide it.",
    ar: "أنت من قدّم طلب الردّ هذا، لذلك يجب أن يبتّ فيه موافق آخر.",
  },
  paused: {
    en: "Approving is paused: paying customer credit out is not available during the pilot. The credit stays on the customer's account. You can still reject a request.",
    ar: "الموافقة متوقفة: دفع أرصدة العملاء غير متاح خلال المرحلة التجريبية. يبقى الرصيد في حساب العميل. ما زال بإمكانك رفض الطلب.",
  },
  loadFailed: {
    en: "Customer credit refunds could not be loaded. Reload the page to try again.",
    ar: "تعذّر تحميل طلبات ردّ رصيد العملاء. أعد تحميل الصفحة للمحاولة مجدداً.",
  },
  customer: { en: "Layla Haddad", ar: "Layla Haddad" },
  reason: {
    en: "Customer withdrew from the purchase and asked for the cheque amount back.",
    ar: "Customer withdrew from the purchase and asked for the cheque amount back.",
  },
} as const;
type Literal = keyof typeof LITERAL;

const BUTTON = {
  confirmCash: { en: "Confirm no dealership costs", ar: "تأكيد عدم تحمّل المعرض مصاريف" },
  approve: { en: "Approve", ar: "موافقة" },
  reject: { en: "Reject", ar: "رفض" },
  /** The Review button's accessible name carries the requester it opens. */
  reviewLayla: { en: "Review · Layla Haddad", ar: "مراجعة · Layla Haddad" },
  reviewOmar: { en: "Review · Omar Nasser", ar: "مراجعة · Omar Nasser" },
  reviewCash: { en: "Review · D-001042", ar: "مراجعة · D-001042" },
  loadMore: { en: "Load More · Credit refund", ar: "تحميل المزيد · ردّ رصيد" },
  loadingMore: { en: "Loading... · Credit refund", ar: "جاري التحميل... · ردّ رصيد" },
} as const;
type Button = keyof typeof BUTTON;

/** "disabled" | "enabled" per button; "absent" = must not render at all. */
type ButtonState = "disabled" | "enabled" | "absent";

/**
 * The redesigned inbox is a queue of rows; every decision (Approve, Reject, Confirm) is made inside the
 * row's Review dialog. List states therefore assert the Review buttons and that NO decision button sits in
 * the list; review states assert the decision buttons of the opened dialog.
 */
const STATES: ReadonlyArray<{
  name: string;
  shows: readonly Literal[];
  absent?: readonly Literal[];
  buttons?: Partial<Record<Button, ButtonState>>;
}> = [
  {
    name: "cash-no-cost-approval-only",
    shows: ["cashKind", "cashDeclaration", "cashReference"],
    buttons: { confirmCash: "enabled", approve: "absent", reject: "absent" },
  },
  {
    name: "cash-no-cost-failed",
    shows: ["cashLoadFailed"],
    absent: ["cashReference", "empty"],
    buttons: { confirmCash: "absent", reviewCash: "absent", approve: "absent", reject: "absent" },
  },
  {
    name: "manager-pilot",
    shows: ["kind", "paused", "own", "customer", "reason"],
    buttons: { reviewLayla: "enabled", reviewOmar: "enabled", approve: "absent", reject: "absent" },
  },
  {
    name: "manager-pilot-review",
    shows: ["kind", "paused", "customer", "reason"],
    buttons: { approve: "disabled", reject: "enabled" },
  },
  {
    name: "manager-own-review",
    shows: ["kind", "own"],
    buttons: { approve: "absent", reject: "absent" },
  },
  {
    name: "manager-open",
    shows: ["kind", "own", "customer", "reason"],
    absent: ["paused"],
    buttons: { reviewLayla: "enabled", approve: "absent", reject: "absent", loadMore: "absent" },
  },
  {
    name: "manager-open-review",
    shows: ["kind", "customer", "reason"],
    buttons: { approve: "enabled", reject: "enabled" },
  },
  {
    name: "manager-more",
    shows: ["kind", "customer", "reason"],
    absent: ["empty"],
    buttons: { reviewLayla: "enabled", loadMore: "enabled", loadingMore: "absent" },
  },
  {
    name: "manager-loading-more",
    shows: ["kind", "customer"],
    absent: ["empty"],
    buttons: { reviewLayla: "enabled", loadMore: "absent", loadingMore: "disabled" },
  },
  {
    name: "manager-empty",
    shows: ["empty"],
    absent: ["paused", "own", "customer"],
    buttons: { reviewLayla: "absent", approve: "absent", reject: "absent", loadMore: "absent" },
  },
  {
    name: "manager-loading",
    shows: ["loading"],
    absent: ["empty", "customer"],
    buttons: { reviewLayla: "absent", approve: "absent" },
  },
  {
    name: "manager-failed",
    shows: ["loadFailed"],
    absent: ["empty", "customer"],
    buttons: { reviewLayla: "absent", approve: "absent" },
  },
  {
    name: "accountant",
    shows: [],
    absent: ["kind", "empty", "loading", "loadFailed", "customer", "paused", "own"],
    buttons: { reviewLayla: "absent", approve: "absent", reject: "absent" },
  },
];
let css = "";

test.beforeAll(async () => {
  mkdirSync(FIXTURES, { recursive: true });
  execFileSync(
    process.execPath,
    [
      resolve(ROOT, "node_modules/vitest/vitest.mjs"),
      "run",
      "components/accounting/RefundApprovalQueueVisualFixture.test.tsx",
      "--maxWorkers=1",
    ],
    {
      cwd: ROOT,
      env: { ...process.env, REFUND_APPROVAL_VISUAL_FIXTURE: "1", REFUND_APPROVAL_VISUAL_FIXTURE_DIR: FIXTURES },
      stdio: "inherit",
    },
  );
  const here = createRequire(__filename);
  const tailwindEntry = here.resolve("@tailwindcss/postcss");
  const tailwindModule = here(tailwindEntry);
  const tailwind = typeof tailwindModule === "function" ? tailwindModule : tailwindModule.default;
  const postcss = here(createRequire(tailwindEntry).resolve("postcss"));
  const input = resolve(ROOT, "app/globals.css");
  css = (await postcss([tailwind({ base: ROOT })]).process(readFileSync(input, "utf8"), { from: input })).css;
  expect(css).toContain("--background");
});

function documentFor(name: string, locale: Locale): string {
  const file = resolve(FIXTURES, `${name}-${locale}.html`);
  expect(existsSync(file), `bridge did not write ${file}`).toBe(true);
  const body = readFileSync(file, "utf8");
  const dir = locale === "ar" ? "rtl" : "ltr";
  return `<!doctype html>
<html dir="${dir}" lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>
<body class="${locale === "ar" ? "font-cairo" : "font-inter"} antialiased"><main class="p-3 sm:p-4 md:p-6" data-testid="surface">${body}</main></body></html>`;
}

for (const locale of LOCALES) {
  for (const viewport of VIEWPORTS) {
    for (const state of STATES) {
      test(`${state.name} · ${locale} · ${viewport.name}px`, async ({ browser }) => {
        const context = await newContainedContext(browser, { viewport: { width: viewport.width, height: viewport.height } });
        const page = await context.newPage();
        try {
          const file = resolve(FIXTURES, `page-${state.name}-${locale}-${viewport.name}.html`);
          writeFileSync(file, documentFor(state.name, locale));
          await page.goto(`file:///${file.replace(/\\/g, "/")}`);

          const dir = locale === "ar" ? "rtl" : "ltr";
          expect(await page.evaluate(() => getComputedStyle(document.body).direction)).toBe(dir);

          for (const key of state.shows) {
            // The reason and the cash declaration share a paragraph with a bold lead-in, so they match as substrings.
            await expect(
              page.getByText(LITERAL[key][locale], { exact: key !== "reason" && key !== "cashDeclaration" }).first(), `${key} paints`,
            ).toBeVisible();
          }
          for (const key of state.absent ?? []) {
            await expect(page.getByText(LITERAL[key][locale], { exact: true }), `${key} is absent`).toHaveCount(0);
          }
          // No raw server English ever reaches the operator.
          await expect(page.getByText("(server English)")).toHaveCount(0);

          for (const [key, want] of Object.entries(state.buttons ?? {}) as Array<[Button, ButtonState]>) {
            const buttons = page.getByRole("button", { name: BUTTON[key][locale], exact: true });
            if (want === "absent") {
              await expect(buttons, `${key} is not offered`).toHaveCount(0);
              continue;
            }
            const first = buttons.first();
            await expect(first, `${key} is shown`).toBeVisible();
            if (want === "disabled") await expect(first, `${key} is disabled`).toBeDisabled();
            else await expect(first, `${key} is enabled`).toBeEnabled();
            // A decision control must be fully reachable on a phone, not clipped by the row.
            const box = await first.boundingBox();
            expect(box, `${key} has a box`).not.toBeNull();
            expect(box!.x, `${key} starts inside the viewport`).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width, `${key} ends inside the viewport`).toBeLessThanOrEqual(viewport.width);
          }

          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, "sideways scroll").toBeLessThanOrEqual(0);

          await page.screenshot({
            path: resolve(OUT_DIR, `shot-${state.name}-${locale}-${viewport.name}.png`),
            fullPage: true,
          });
        } finally {
          await context.close();
        }
      });
    }
  }
}
