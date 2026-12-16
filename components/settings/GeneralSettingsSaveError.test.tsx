/**
 * SCRUM-1146 follow-up: the general settings save shows a coded server refusal (the org-currency lock) in the user's
 * language from its `ServerError_<code>` entry, and falls back to the refusal's own message when it has no code.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import GeneralSettingsPage from "@/app/(dashboard)/[orgId]/settings/general/page";
import { getDictionary } from "@/lib/i18n/dictionaries";

const en = getDictionary("en") as Record<string, string>;
const ar = getDictionary("ar") as Record<string, string>;
const LOCKED = "ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT";
const state: { locale: "en" | "ar"; upsert: (...args: unknown[]) => Promise<unknown> } = { locale: "en", upsert: async () => ({}) };
const toastError = vi.hoisted(() => vi.fn());

vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_123" }) }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => ((state.locale === "ar" ? ar : en) as Record<string, string>)[key] ?? key,
    isRtl: state.locale === "ar",
    locale: state.locale,
  }),
}));
vi.mock("@/hooks/useOrgSettings", () => ({ useOrgSettings: () => ({ currency: "JOD" }) }));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: () => undefined,
    useMutation: (reference: never) => (getFunctionName(reference) === "orgSettings:upsert" ? (...args: unknown[]) => state.upsert(...args) : vi.fn(async () => ({}))),
  };
});

async function saveRefusedWith(error: unknown): Promise<string> {
  state.upsert = async () => { throw error; };
  render(<GeneralSettingsPage />);
  fireEvent.click(screen.getByText(state.locale === "ar" ? ar.SaveGeneralSettings : en.SaveGeneralSettings));
  await waitFor(() => expect(toastError).toHaveBeenCalled());
  return String(toastError.mock.calls[0][0]);
}

beforeEach(() => { toastError.mockClear(); state.locale = "en"; });
afterEach(() => cleanup());

describe("general settings save refusals", () => {
  test("a coded org-currency lock refusal reads in Arabic when the locale is Arabic, never the server's English", async () => {
    state.locale = "ar";
    const text = await saveRefusedWith(new ConvexError({ code: LOCKED, message: "raw english" }));
    expect(text).toBe(ar[`ServerError_${LOCKED}`]);
    expect(text).toMatch(/[\u0600-\u06FF]/);
    expect(text).not.toContain("raw english");
  });

  test("the same refusal reads in English when the locale is English", async () => {
    expect(await saveRefusedWith(new ConvexError({ code: LOCKED, message: "raw english" }))).toBe(en[`ServerError_${LOCKED}`]);
  });

  test("an uncoded refusal falls back to its own message", async () => {
    state.locale = "ar";
    expect(await saveRefusedWith(new ConvexError("Plain refusal text."))).toBe("Plain refusal text.");
  });
});
