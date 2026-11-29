// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TopNav } from "./TopNav";
import { OrgProvider } from "@/components/providers/OrgProvider";
import { LanguageProvider } from "@/components/providers/LanguageProvider";
import { MessengerProvider } from "@/components/messages/MessengerContext";

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexAuth: () => ({ isAuthenticated: true }),
    useQuery: (ref: never) => {
      const name = getFunctionName(ref);
      if (name === "organizations:listMine") return [{ _id: "org-a", name: "Dealer" }];
      if (name === "memberships:getMyMembership") return { roleName: "OWNER", isSystemOwnerRole: false, permissions: ["view:finance"] };
      if (name === "notifications:list") return [];
      return null;
    },
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  };
});
vi.mock("@clerk/nextjs", () => ({ UserButton: () => <span>User menu</span> }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ orgId: "org-a" }),
  usePathname: () => "/org-a/accounting", useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
const broken = vi.hoisted(() => ({ assistant: true, whatsNew: false }));
vi.mock("@/components/assistant/ExpenseAssistantButton", () => ({
  ExpenseAssistantButton: () => {
    if (broken.assistant) throw new Error("Could not find public function aiAssistant:getAvailability");
    return null;
  },
}));
vi.mock("@/components/layout/WhatsNewButton", () => ({
  WhatsNewButton: () => {
    if (broken.whatsNew) throw new Error("Could not find public function changelog:getLatestPublishedAt");
    return null;
  },
}));

beforeEach(() => {
  broken.assistant = true;
  broken.whatsNew = false;
  vi.stubGlobal("localStorage", { getItem: () => "en", setItem: () => {} });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("a throwing what's-new button does not unmount the top bar", () => {
  broken.assistant = false;
  broken.whatsNew = true;
  render(<OrgProvider><LanguageProvider><MessengerProvider><TopNav /></MessengerProvider></LanguageProvider></OrgProvider>);
  expect(screen.getByText("User menu")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Toggle navigation menu" })).toBeTruthy();
});

test("a throwing expense assistant button does not unmount the top bar", () => {
  render(<OrgProvider><LanguageProvider><MessengerProvider><TopNav /></MessengerProvider></LanguageProvider></OrgProvider>);
  expect(screen.getByText("User menu")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Toggle navigation menu" })).toBeTruthy();
  // The phone drawer mounts its own copy of the button.
  fireEvent.click(screen.getByRole("button", { name: "Toggle navigation menu" }));
  expect(screen.getByText("User menu")).toBeTruthy();
});
