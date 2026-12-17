import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { HeldCommissionsPanel, HeldCommissionsSection } from "./HeldCommissionsPanel";

type Held = {
  saleId: Id<"sales">; saleDate: number; salespersonId: Id<"users">; salespersonName: string;
  commissionMinor: number; currency: string; reason: "INVOICE_UNSETTLED" | "INVOICE_UNPROVABLE";
  invoiceOutstandingMinor: number | null;
};
const state = vi.hoisted(() => ({
  locale: "en" as "en" | "ar",
  result: undefined as { held: Held[]; truncated: boolean } | undefined,
  calls: [] as Array<{ name: string; args: unknown }>,
  fail: false,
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
    useQuery: (reference: never, args: unknown) => {
      state.calls.push({ name: getFunctionName(reference), args });
      if (state.fail) throw new Error("raw server detail");
      return state.result;
    },
  };
});
afterEach(() => {
  cleanup();
  state.locale = "en";
  state.result = undefined;
  state.calls = [];
  state.fail = false;
});

const orgId = "org1" as Id<"organizations">;
const row = (over: Partial<Held> = {}): Held => ({
  saleId: "sale1" as Id<"sales">, saleDate: Date.UTC(2026, 11, 1, 9), salespersonId: "u1" as Id<"users">,
  salespersonName: "Rami", commissionMinor: 125_500, currency: "JOD", reason: "INVOICE_UNSETTLED",
  invoiceOutstandingMinor: 4_000_250, ...over,
});

test("reads only the held-commission list and says it is loading until it arrives", () => {
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  expect(screen.getByRole("status").textContent).toBe(dictionaries.en.HeldCommissionsLoading);
  expect(state.calls).toEqual([{ name: "commissionHolds:listHeldCommissions", args: { orgId } }]);
});

test("an empty list says no commission is held", () => {
  state.result = { held: [], truncated: false };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  expect(screen.getByText(dictionaries.en.HeldCommissionsEmpty)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

test("lists each held commission with the server's amounts and its reason, and links the sale", () => {
  state.result = { held: [row(), row({ saleId: "sale2" as Id<"sales">, salespersonName: "Huda", reason: "INVOICE_UNPROVABLE", invoiceOutstandingMinor: null })], truncated: false };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  const first = within(rows[0]!);
  expect(first.getByText("Rami")).toBeTruthy();
  expect(first.getByText("125.500 JOD")).toBeTruthy();
  expect(first.getByText("4,000.250 JOD")).toBeTruthy();
  expect(first.getByText(dictionaries.en.HeldCommissionReason_INVOICE_UNSETTLED)).toBeTruthy();
  expect(first.getByRole("link", { name: dictionaries.en.HeldCommissionsOpenSale }).getAttribute("href")).toBe("/org1/sales/sale1/deal");
  const second = within(rows[1]!);
  expect(second.getByText(dictionaries.en.HeldCommissionReason_INVOICE_UNPROVABLE)).toBeTruthy();
  expect(second.getByText("—")).toBeTruthy();
  expect(screen.queryByText(dictionaries.en.HeldCommissionsTruncated)).toBeNull();
});

// The link opens the deal page, which is guarded on view:sales; payroll staff without it get the row without a dead link.
test("without view:sales the row shows no link to the sale and no empty link column", () => {
  state.result = { held: [row()], truncated: false };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale={false} />);
  expect(screen.getByText("Rami")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText(dictionaries.en.HeldCommissionsOpenSale)).toBeNull();
  expect(screen.getAllByRole("columnheader")).toHaveLength(5);
});

test("a truncated list says more may be held", () => {
  state.result = { held: [row()], truncated: true };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  expect(screen.getByRole("note").textContent).toBe(dictionaries.en.HeldCommissionsTruncated);
});

test("Arabic shows the Arabic reason and the Arabic currency symbol with Western digits", () => {
  state.locale = "ar";
  state.result = { held: [row()], truncated: false };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  expect(screen.getByText(dictionaries.ar.HeldCommissionsTitle)).toBeTruthy();
  expect(screen.getByText(dictionaries.ar.HeldCommissionReason_INVOICE_UNSETTLED)).toBeTruthy();
  expect(screen.getByText("125.500 د.أ")).toBeTruthy();
  // A numeric date forced onto an LTR line can join the day and year in Chromium.
  expect(screen.getByText(/^[0-9]+\s+\p{Script=Arabic}.*\s+[0-9]{4}$/u).dir).toBe("rtl");
});

test("a failed read shows the localized load failure instead of the server's message", () => {
  state.fail = true;
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(<HeldCommissionsSection orgId={orgId} canOpenSale />);
  expect(screen.getByRole("alert").textContent).toBe(dictionaries.en.HeldCommissionsLoadFailed);
  expect(screen.queryByText("raw server detail")).toBeNull();
  quiet.mockRestore();
});

test("a row with an unrenderable sale date shows a dash rather than failing the page", () => {
  state.result = { held: [row({ saleDate: Number.MAX_VALUE, invoiceOutstandingMinor: 1 })], truncated: false };
  render(<HeldCommissionsPanel orgId={orgId} canOpenSale />);
  expect(screen.getAllByText("—")).toHaveLength(1);
});
