/**
 * SCRUM-1098: the customer dialog's "Submit application" button shows a coded `createFromQuote` refusal in the user's
 * language (the code resolves through `getLocalizedErrorMessage`), not the English server text. Real LanguageProvider and
 * dialog; only the Convex hooks, router, org context and the heavy neighbouring panels are replaced.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { LanguageProvider } from "@/components/providers/LanguageProvider";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { CustomerDetailsDialog } from "./CustomerDetailsDialog";

const fixture = vi.hoisted(() => ({ toastError: vi.fn(), createError: null as unknown }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "customers:get") return { _id: "cust_1", firstName: "Layla", lastName: "Security", createdAt: 1_700_000_000_000 };
      if (name === "customers:getRelations") {
        return {
          sales: [], leads: [], tasks: [], deposits: [], depositsTruncated: false,
          quotes: [{ _id: "quote_1", vehicleDesc: "Kia Sportage", companyName: "", vehiclePrice: 12_500, status: "DRAFT", mode: "CASH", createdAt: 1_700_000_000_000 }],
        };
      }
      if (name === "orgSettings:getLogoUrl") return null;
      if (name === "orgSettings:get") return { currency: "JOD" };
      return undefined;
    },
    useMutation: (reference: never) => async () => {
      if (getFunctionName(reference) === "applications:createFromQuote" && fixture.createError) throw fixture.createError;
      return "app_1";
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_1" }) }));
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ hasPermission: () => true }) }));
vi.mock("@/components/deposits/QuoteDepositManager", () => ({ QuoteDepositManager: () => null }));
vi.mock("@/components/customers/CustomerFinancialsTab", () => ({ CustomerFinancialsTab: () => null }));
vi.mock("@/components/sales/QuotePrintTemplate", () => ({ QuotePrintTemplate: () => null }));
vi.mock("@/lib/htmlToPdf", () => ({ downloadElementAsPdf: vi.fn() }));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: fixture.toastError } }));

beforeEach(() => {
  fixture.toastError.mockClear();
  fixture.createError = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("ar: a consigned-car cash refusal from createFromQuote is toasted in Arabic, not as the English server text", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "ar", setItem: () => {} });
  fixture.createError = new ConvexError({
    code: "CASH_DEAL_SOURCED_VEHICLE_REFUSED",
    message: "A consigned car cannot be sold through a cash deal. Use Submit Sale for this car. Nothing has been changed.",
  });
  render(
    <LanguageProvider>
      <CustomerDetailsDialog customerId={"cust_1" as Id<"customers">} open onOpenChange={() => undefined} />
    </LanguageProvider>
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: /الصفقات/ }), { button: 0, ctrlKey: false });

  fireEvent.click(screen.getByRole("button", { name: dictionaries.ar.SubmitApplication }));

  await waitFor(() => expect(fixture.toastError).toHaveBeenCalledTimes(1));
  expect(fixture.toastError).toHaveBeenCalledWith(dictionaries.ar.ServerError_CASH_DEAL_SOURCED_VEHICLE_REFUSED);
});
