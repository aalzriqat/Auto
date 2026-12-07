/**
 * SCRUM-1099 (decision SCRUM-1099#c26767): on a CASH deal the two approval-stage toasts say "deal", not "application",
 * in English and Arabic. A financed deal keeps "Application marked as under review." and "Application Approved!".
 *
 * The toast is the `fallbackKey` the hook hands `trackRecorded`; `DealCockpit` turns it into `toast.success(t(key))`.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";

vi.mock("convex/react", () => ({ useMutation: () => async () => null }));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useFinancedCreditDecision } from "./useFinancedCreditDecision";

const en = dictionaries.en as Record<string, string>;
const ar = dictionaries.ar as Record<string, string>;

afterEach(() => vi.clearAllMocks());

async function toastKeyFor(status: "UNDER_REVIEW" | "APPROVED", cashDeal: boolean): Promise<string> {
  const trackRecorded = vi.fn<(run: () => Promise<unknown>, fallbackKey: string) => Promise<unknown>>(async (run) => run());
  const { result } = renderHook(() =>
    useFinancedCreditDecision({
      orgId: "org1" as Id<"organizations">,
      applicationId: "app1" as Id<"financeApplications">,
      trackRecorded: trackRecorded as never,
      cashDeal,
      t: (key: string) => key,
    }),
  );
  await act(() => result.current.recordCreditStatus(status));
  expect(trackRecorded).toHaveBeenCalledTimes(1);
  return trackRecorded.mock.calls[0][1];
}

describe("the approval toasts on a cash deal say deal", () => {
  test("marking a cash deal under review and approving it toast the deal wording in English and Arabic", async () => {
    const underReview = await toastKeyFor("UNDER_REVIEW", true);
    const approved = await toastKeyFor("APPROVED", true);
    expect([en[underReview], ar[underReview]]).toEqual(["Deal marked as under review.", "تم وضع الصفقة قيد المراجعة."]);
    expect([en[approved], ar[approved]]).toEqual(["Deal approved.", "تم اعتماد الصفقة."]);
  });

  test("control: a financed deal keeps the application wording, unchanged", async () => {
    const underReview = await toastKeyFor("UNDER_REVIEW", false);
    const approved = await toastKeyFor("APPROVED", false);
    expect([underReview, en[underReview], ar[underReview]]).toEqual([
      "AppUnderReviewSuccess",
      "Application marked as under review.",
      "تم وضع علامة قيد المراجعة على الطلب.",
    ]);
    expect([approved, en[approved], ar[approved]]).toEqual([
      "AppApprovedSuccess",
      "Application Approved!",
      "تمت الموافقة على الطلب بنجاح!",
    ]);
  });
});
