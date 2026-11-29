// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import OrgDashboardLayout from "@/app/(dashboard)/[orgId]/layout";

vi.mock("@/components/layout/TopNav", () => ({ TopNav: () => <header>Top bar</header> }));
vi.mock("@/components/layout/Sidebar", () => ({ Sidebar: () => <nav>Sidebar</nav> }));
vi.mock("@/components/providers/OrgProvider", () => ({
  OrgProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOrg: () => ({ activeOrgId: "org-a" }),
}));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));
vi.mock("@/hooks/useOrgSettings", () => ({ useOrgSettings: () => null }));
vi.mock("@/components/feedback/FeedbackWidget", () => ({ FeedbackWidget: () => null }));
vi.mock("@/components/assistant/ExpenseAssistant", () => ({
  ExpenseAssistant: () => {
    throw new Error("Could not find public function aiAssistant:getAvailability");
  },
}));
vi.mock("@/components/support/SupportAccessBanner", () => ({ SupportAccessBanner: () => null }));
vi.mock("@/components/admin/ImpersonationBanner", () => ({ ImpersonationBanner: () => null }));
vi.mock("@/components/providers/PresenceTracker", () => ({ PresenceTracker: () => null }));
vi.mock("@/components/providers/LocaleSync", () => ({ LocaleSync: () => null }));
vi.mock("@/components/layout/UpdateBanner", () => ({ UpdateBanner: () => null }));
vi.mock("@/components/messages/MessengerContext", () => ({ MessengerProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/messages/FloatingMessenger", () => ({ FloatingMessenger: () => null }));
vi.mock("@/components/messages/MessengerOnboarding", () => ({ MessengerOnboarding: () => null }));
vi.mock("@/components/search/GlobalSearchOnboarding", () => ({ GlobalSearchOnboarding: () => null }));
vi.mock("@/components/website/WebsiteOnboarding", () => ({ WebsiteOnboarding: () => null }));
vi.mock("@/components/layout/FeatureSpotlight", () => ({ FeatureSpotlight: () => null }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/org-a/accounting" }));

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("a throwing expense assistant panel leaves the shell and the page", () => {
  render(<OrgDashboardLayout><p>Page content</p></OrgDashboardLayout>);
  expect(screen.getByText("Top bar")).toBeTruthy();
  expect(screen.getByText("Sidebar")).toBeTruthy();
  expect(screen.getByText("Page content")).toBeTruthy();
});
