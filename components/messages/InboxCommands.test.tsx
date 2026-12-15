import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { useSocialQueue } from "@/components/social-inbox/useSocialQueue";
import { SocialConversationDialog } from "@/components/leads/SocialConversationDialog";
import { NewConversationDialog } from "./NewConversationDialog";

const mock = vi.hoisted(() => ({
  manager: true,
  write: vi.fn(),
  read: vi.fn(),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const command = (ref: never) => (args: unknown) =>
    mock.write(getFunctionName(ref), args);
  const events = [
    {
      _id: "e",
      kind: "dm",
      platform: "instagram",
      senderDisplayName: "Layan",
      text: "Hello",
      _creationTime: 1,
    },
  ];
  return {
    useMutation: command,
    useAction: command,
    usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
    useQuery: (ref: never, args: unknown) => {
      if (args === "skip") return;
      const name = getFunctionName(ref);
      mock.read(name, args);
      if (name === "directMessages:getOrgMembers")
        return ["Sam", "Tala"].map((name) => ({
          _id: name,
          name,
          email: name + "@example.test",
        }));
      if (name === "socialInbox:listEventsForConversation") return events;
      if (name === "vehicles:listAll")
        return [{ _id: "v1", make: "Toyota", model: "Camry", year: 2025 }];
      return null;
    },
  };
});
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, locale: "en" }),
}));
vi.mock("@/components/providers/OrgProvider", () => ({
  useOrg: () => ({ activeOrgId: "org" }),
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (key: string) =>
      key === "view:leads" || (key === "approve:requests" && mock.manager),
  }),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
const orgId = "org" as Id<"organizations">;
beforeEach(() => {
  vi.clearAllMocks();
  mock.manager = true;
  mock.write.mockResolvedValue({});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it.each([true, false])(
  "keeps both resync commands separate with manager=%s",
  async (manager) => {
    mock.manager = manager;
    const { result } = renderHook(useSocialQueue);
    await act(async () => {
      await result.current.handleResyncNames();
    });
    await act(async () => {
      await result.current.handleResyncVehicleLinks();
    });
    expect(mock.write.mock.calls).toEqual(
      manager
        ? [
            ["socialInboxBackfill:resyncContactNames", { orgId }],
            ["socialInboxBackfill:resyncEvents", { orgId }],
          ]
        : [],
    );
  },
);
it.each([true, false])(
  "scopes a customer reply and restricts the vehicle selector with manager=%s",
  async (manager) => {
    mock.manager = manager;
    const conversationKey = {
      customerId: "customer" as Id<"customers">,
      platform: "instagram",
      conversationKind: "dm",
      conversationPostId: null,
    } as const;
    render(
      <SocialConversationDialog
        open
        onOpenChange={vi.fn()}
        recipient="Layan"
        conversationKey={conversationKey}
      />,
    );
    expect(mock.read).toHaveBeenCalledWith(
      "socialInbox:listEventsForConversation",
      {
        orgId,
        customerId: "customer",
        platform: "instagram",
        conversationKind: "dm",
      },
    );
    expect(!!screen.queryByRole("combobox")).toBe(manager);
    const field = screen.getByRole("textbox");
    fireEvent.focus(field);
    expect(screen.queryByText("SocialAiSuggestReply")).toBeNull();
    fireEvent.change(field, { target: { value: "  Yes  " } });
    fireEvent.click(screen.getByRole("button", { name: /LeadSendTo.*Layan/ }));
    await waitFor(() =>
      expect(mock.write.mock.calls).toEqual([
        [
          "instagramEngagement:sendInstagramDirectMessage",
          { orgId, customerId: "customer", message: "  Yes  " },
        ],
      ]),
    );
  },
);
it.each(["dm", "group"] as const)(
  "starts the chosen %s with selected recipients only",
  async (mode) => {
    render(
      <NewConversationDialog
        open
        mode={mode}
        orgId={orgId}
        onClose={vi.fn()}
        onConversationCreated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("Sam"));
    if (mode === "group") {
      fireEvent.click(screen.getByText("Tala"));
      fireEvent.change(screen.getByLabelText("MessagesGroupNamePlaceholder"), {
        target: { value: "  Team  " },
      });
    }
    fireEvent.click(
      screen.getByText(mode === "group" ? "InboxNewGroup" : "InboxStart"),
    );
    await waitFor(() =>
      expect(mock.write.mock.calls).toEqual([
        mode === "group"
          ? [
              "directMessages:createGroup",
              { orgId, memberIds: ["Sam", "Tala"], name: "Team" },
            ]
          : ["directMessages:getOrCreateDm", { orgId, otherUserId: "Sam" }],
      ]),
    );
  },
);
