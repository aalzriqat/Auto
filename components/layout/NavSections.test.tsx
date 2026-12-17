import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";
import { NavSections, PlanCard } from "./NavSections";
import { OrgProvider } from "@/components/providers/OrgProvider";
import { LanguageProvider } from "@/components/providers/LanguageProvider";
import { visibleNavGroups, visibleFooterNavItems } from "@/lib/navigation";
import { DEFAULT_ROLE_TEMPLATES } from "../../convex/utils/permissions";

const state = vi.hoisted(() => ({ pathname: "/org-a/accounting" }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexAuth: () => ({ isAuthenticated: true }),
    useQuery: (ref: never) => {
      const name = getFunctionName(ref);
      if (name === "organizations:listMine")
        return [{ _id: "org-a", name: "Dealer" }];
      return null;
    },
    useMutation: () => vi.fn(),
  };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({ orgId: "org-a" }),
  usePathname: () => state.pathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const permissionsOf = (role: string) => [
  ...DEFAULT_ROLE_TEMPLATES.find((template) => template.name === role)!
    .permissions,
];

function stubStorage(initial: Record<string, string>) {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => initial[key] ?? null,
    setItem: vi.fn(),
  });
}

function mount(ui: React.ReactElement) {
  return render(
    <OrgProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </OrgProvider>,
  );
}

const ownerNav = (
  props: Partial<React.ComponentProps<typeof NavSections>> = {},
) => (
  <NavSections
    permissions={permissionsOf("OWNER")}
    isOwner
    density="desktop"
    {...props}
  />
);

beforeEach(() => {
  state.pathname = "/org-a/accounting";
  stubStorage({ "autoflow-locale": "en" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("grouped sections", () => {
  test("owner sees the workspace controls, in order, and a single labelled navigation landmark", () => {
    mount(ownerNav());
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(
      within(nav).getByText("Customers & sales").closest("summary"),
    ).toBeTruthy();
    expect(within(nav).getByText("Inventory & sourcing")).toBeTruthy();
    expect(within(nav).getByText("Finance & reports")).toBeTruthy();
    const captions = [
      "Customers & sales",
      "Inventory & sourcing",
      "Finance & reports",
      "Settings",
    ].map((caption) => within(nav).getByText(caption));
    for (let i = 1; i < captions.length; i++) {
      expect(
        captions[i - 1].compareDocumentPosition(captions[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  test("captions never use uppercase or letter-spacing (both break Arabic joining)", () => {
    mount(ownerNav());
    const caption = screen.getByText("Customers & sales");
    expect(caption.className).not.toMatch(/uppercase|tracking-/);
  });

  test("Notifications and Billing are not rows in the list", () => {
    mount(ownerNav());
    expect(document.querySelector('a[href="/org-a/notifications"]')).toBeNull();
    expect(
      document.querySelector('a[href="/org-a/settings/billing"]'),
    ).toBeNull();
  });

  test("Settings reads Commission rules, not the earned Commissions label", () => {
    mount(ownerNav());
    expect(
      document.querySelector('a[href="/org-a/settings/commission"]')
        ?.textContent,
    ).toContain("Commission rules");
    expect(
      document.querySelector('a[href="/org-a/commissions"]')?.textContent,
    ).toContain("Commissions");
  });

  test("a member with no permissions gets an empty navigation", () => {
    mount(<NavSections permissions={[]} isOwner={false} density="desktop" />);
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("active route", () => {
  test("marks only the matching link with aria-current", () => {
    state.pathname = "/org-a/sales/abc123";
    mount(ownerNav());
    const current = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.getAttribute("href"))).toEqual([
      "/org-a/sales",
    ]);
  });

  test("matches on a path-segment boundary", () => {
    state.pathname = "/org-a/sales-reports";
    mount(ownerNav());
    expect(
      screen
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page"),
    ).toEqual([]);
  });
});

describe("Settings disclosure", () => {
  const settingsButton = () => screen.getByRole("button", { name: "Settings" });

  test("is closed by default and its links are out of the accessibility tree", () => {
    mount(ownerNav());
    expect(settingsButton().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: "Branches" })).toBeNull();
    // Still in the document, so audits and tests that look for the href find it.
    expect(
      document.querySelector('a[href="/org-a/settings/branches"]'),
    ).not.toBeNull();
  });

  test("the button controls the list, opening it closes the current business area", () => {
    mount(ownerNav());
    const button = settingsButton();
    const finance = screen.getByText("Finance & reports").closest("details")!;
    expect(finance.open).toBe(true);
    fireEvent.click(button);
    expect(finance.open).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(button.getAttribute("aria-controls")!)?.hidden,
    ).toBe(false);
    expect(screen.getByRole("link", { name: "Branches" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Accounting" })).toBeNull();
    expect(
      finance.querySelector('[aria-current="location"]')?.textContent,
    ).toContain("Accounting");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
  test("reveals the new section when the current route changes", () => {
    state.pathname = "/org-a/settings/branches";
    const { rerender } = mount(ownerNav());
    expect(settingsButton().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(settingsButton());
    expect(
      screen
        .getByRole("button", { name: /Settings.*Branches/ })
        .getAttribute("aria-current"),
    ).toBe("location");
    state.pathname = "/org-a/leads/123";
    rerender(
      <OrgProvider>
        <LanguageProvider>{ownerNav()}</LanguageProvider>
      </OrgProvider>,
    );
    expect(
      screen.getByRole("link", { name: "Leads" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(settingsButton().getAttribute("aria-expanded")).toBe("false");
  });
  test("Escape returns desktop focus to the controlling summary", () => {
    mount(ownerNav());
    const link = screen.getByRole("link", { name: "Accounting" });
    link.focus();
    fireEvent.keyDown(link, { key: "Escape" });
    expect(document.activeElement).toBe(
      screen.getByText("Finance & reports").closest("summary"),
    );
    expect(screen.queryByRole("link", { name: "Accounting" })).toBeNull();
  });
  test("a manager whose only Settings item is Team gets a plain list, no toggle", () => {
    mount(
      <NavSections
        permissions={permissionsOf("MANAGER")}
        isOwner={false}
        density="desktop"
      />,
    );
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.getByRole("link", { name: "Team" })).toBeTruthy();
  });
});

describe("Approvals badge and navigation callback", () => {
  test("renders the count the caller supplies, only on Approvals", () => {
    mount(ownerNav({ badges: { Approvals: 4 } }));
    const approvals = document.querySelector('a[href="/org-a/approvals"]')!;
    expect(approvals.textContent).toContain("4");
    expect(
      document.querySelector('a[href="/org-a/tasks"]')!.textContent,
    ).not.toMatch(/\d/);
  });

  test("renders no badge for zero, null or absent counts", () => {
    for (const badges of [{ Approvals: 0 }, { Approvals: null }, undefined]) {
      const { unmount } = mount(ownerNav({ badges }));
      expect(
        document.querySelector('a[href="/org-a/approvals"]')!.textContent,
      ).toBe("Approvals");
      unmount();
    }
  });

  test("onNavigate fires when a link is chosen (the drawer closes on it)", () => {
    const onNavigate = vi.fn();
    mount(ownerNav({ onNavigate, density: "drawer" }));
    fireEvent.click(screen.getByText("Customers & sales"));
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Leads" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  test("drawer rows are at least 44px high and desktop rows 40px", () => {
    const { unmount } = mount(ownerNav({ density: "drawer" }));
    expect(
      screen.getByRole("link", { name: "Accounting" }).className,
    ).toContain("h-11");
    unmount();
    mount(ownerNav({ density: "desktop" }));
    expect(
      screen.getByRole("link", { name: "Accounting" }).className,
    ).toContain("h-10");
  });
});

describe("Arabic", () => {
  test("captions and the renamed Settings entry are translated", () => {
    stubStorage({ "autoflow-locale": "ar" });
    mount(ownerNav());
    expect(screen.getByText("العملاء والمبيعات")).toBeTruthy();
    expect(screen.getByText("المخزون والتوريد")).toBeTruthy();
    expect(screen.getByText("المالية والتقارير")).toBeTruthy();
    expect(screen.getByRole("button", { name: "الإعدادات" })).toBeTruthy();
    expect(
      document.querySelector('a[href="/org-a/settings/commission"]')
        ?.textContent,
    ).toContain("قواعد العمولات");
    expect(
      screen.getByRole("navigation", { name: "التنقل الرئيسي" }),
    ).toBeTruthy();
  });
});

describe("plan card", () => {
  test.each([
    ["en", "Manage plan & billing"],
    ["ar", "إدارة الخطة والفوترة"],
  ])("shows the management cue and finds it by name in %s", (locale, label) => {
    stubStorage({ "autoflow-locale": locale });
    mount(
      <>
        {ownerNav()}
        <PlanCard permissions={[]} isOwner density="desktop" />
      </>,
    );
    expect(screen.getByRole("link", { name: label }).getAttribute("href")).toBe(
      "/org-a/settings/billing",
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: label },
    });
    expect(
      within(screen.getByRole("navigation"))
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("/org-a/settings/billing");
  });
  test("links the owner to Billing", () => {
    mount(
      <PlanCard
        permissions={permissionsOf("OWNER")}
        isOwner
        density="desktop"
      />,
    );
    expect(
      document.querySelector(
        '[data-nav-surface="plan-card"] a[href="/org-a/settings/billing"]',
      ),
    ).not.toBeNull();
  });

  test("renders nothing for a non-owner", () => {
    const { container } = mount(
      <PlanCard
        permissions={permissionsOf("OWNER")}
        isOwner={false}
        density="drawer"
      />,
    );
    expect(container.querySelector("a")).toBeNull();
  });

  test("marks itself current on the billing page", () => {
    state.pathname = "/org-a/settings/billing";
    mount(<PlanCard permissions={[]} isOwner density="drawer" />);
    expect(screen.getByRole("link").getAttribute("aria-current")).toBe("page");
  });
});

describe.each(["desktop", "drawer"] as const)("%s route parity", (density) => {
  test("dashboard adds bounded shortcuts and the approvals badge survives switching areas", () => {
    state.pathname = "/org-a/dashboard";
    mount(ownerNav({ density, badges: { Approvals: 7 } }));
    expect(
      screen.getAllByRole("link").map((a) => a.getAttribute("href")),
    ).toEqual([
      "/org-a/dashboard",
      "/org-a/tasks",
      "/org-a/approvals",
      "/org-a/deals",
      "/org-a/vehicles",
      "/org-a/reports",
    ]);
    expect(document.querySelectorAll("nav [aria-controls]")).toHaveLength(4);
    for (const area of [
      "Customers & sales",
      "Inventory & sourcing",
      "Finance & reports",
      "Settings",
    ]) {
      fireEvent.click(screen.getByText(area));
      expect(screen.getByRole("link", { name: /Approvals.*7/ })).toBeTruthy();
      expect(
        document.querySelectorAll(
          "nav details[open],nav button[aria-expanded=true]",
        ),
      ).toHaveLength(1);
    }
  });

  test("finds a hidden page by exact name across languages and restores the open workspace", () => {
    const onNavigate = vi.fn();
    mount(ownerNav({ density, onNavigate }));
    const input = screen.getByRole("searchbox", { name: "Find a page" });
    fireEvent.change(input, { target: { value: " الفروع " } });
    expect(
      screen.getByRole("link", { name: "Branches" }).getAttribute("href"),
    ).toBe("/org-a/settings/branches");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen
        .getByRole("link", { name: "Accounting" })
        .getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.change(input, { target: { value: "PAYROLL" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledOnce();
    expect((input as HTMLInputElement).value).toBe("");
  });
  test("search cannot surface owner-only destinations to members with matching grants", () => {
    mount(ownerNav({ density, isOwner: false }));
    const input = screen.getByRole("searchbox");
    for (const value of ["Billing", "Branches", "Commission rules"]) {
      fireEvent.change(input, { target: { value } });
      expect(screen.queryAllByRole("link")).toHaveLength(0);
      expect(screen.getByRole("status").textContent).toBe("No results");
    }
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(input);
  });
  test("a route opens its own pages instead of quick access", () => {
    state.pathname = "/org-a/vehicles/123";
    mount(ownerNav({ density }));
    expect(screen.queryByText("Quick access")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Vehicles" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("link", { name: "Suppliers" })).toBeTruthy();
  });
  const members = [
    { name: "reports only", permissions: ["view:reports"], isOwner: false },
    {
      name: "marketplace only",
      permissions: ["marketplace:respond"],
      isOwner: false,
    },
    ...DEFAULT_ROLE_TEMPLATES.map((role) => ({
      name: role.name,
      permissions: role.permissions,
      isOwner: role.name === "OWNER",
    })),
    {
      name: "disbursement only",
      permissions: ["confirm:finance_disbursement"],
      isOwner: false,
    },
    {
      name: "custom with all owner grants",
      permissions: permissionsOf("OWNER"),
      isOwner: false,
    },
    { name: "owner without grants", permissions: [], isOwner: true },
  ];
  test.each(members)(
    "renders the full allowed catalog for $name",
    ({ permissions, isOwner }) => {
      state.pathname = "/org-a/dashboard";
      const props = { permissions, isOwner, density };
      const { container } = mount(
        <>
          <NavSections {...props} />
          <PlanCard {...props} />
        </>,
      );
      const groups = visibleNavGroups(permissions, isOwner);
      const direct = groups
        .filter((s) => s.group.id === "overview" || s.items.length === 1)
        .flatMap((s) => s.items);
      const hrefs = () =>
        screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
      const hidden = groups
        .filter((g) => g.items.length > 1 && g.group.id !== "overview")
        .flatMap((g) => g.items);
      const shortcuts = ["/deals", "/vehicles", "/reports"].flatMap((href) =>
        hidden.filter((item) => item.href === href),
      );
      const initial = hrefs();
      expect(initial).toEqual(
        [
          ...direct,
          ...shortcuts,
          ...visibleFooterNavItems(permissions, isOwner),
        ].map((item) => "/org-a" + item.href),
      );
      const reached = new Set(initial);
      const triggers = container.querySelectorAll(
        "nav summary, nav button[aria-expanded]",
      );
      expect(triggers.length).toBe(
        groups.filter((s) => s.group.id !== "overview" && s.items.length > 1)
          .length,
      );
      for (const trigger of triggers) {
        fireEvent.click(trigger);
        const links = within(
          document.getElementById(trigger.getAttribute("aria-controls")!)!,
        ).getAllByRole("link");
        const visible = hrefs();
        for (const link of links) {
          expect(visible).toContain(link.getAttribute("href"));
          reached.add(link.getAttribute("href"));
        }
      }
      const expected = [
        ...visibleNavGroups(permissions, isOwner).flatMap(
          (section) => section.items,
        ),
        ...visibleFooterNavItems(permissions, isOwner),
      ].map((item) => "/org-a" + item.href);
      expect(
        Array.from(container.querySelectorAll("a"), (a) =>
          a.getAttribute("href"),
        ),
      ).toEqual(expected);
      expect([...reached].sort()).toEqual([...expected].sort());
    },
  );
});
