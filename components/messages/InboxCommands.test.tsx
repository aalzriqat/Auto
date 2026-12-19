import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { SocialQueueView } from "@/components/social-inbox/SocialQueueView";
import { SocialConversationDialog } from "@/components/leads/SocialConversationDialog";
import { NewConversationDialog } from "./NewConversationDialog";

const mock = vi.hoisted(() => ({
  manager: true,
  edit: false,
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
      if (name === "aiDrafts:getAvailability") return { enabled: true };
      if (name === "aiDrafts:getDraft")
        return { status: "ready", text: "Test drive" };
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
      key === "view:leads" ||
      (key === "edit:leads" && mock.edit) ||
      (key === "approve:requests" && mock.manager),
  }),
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("@/components/ui/sonner", () => ({ toast: toasts }));
const orgId = "org" as Id<"organizations">;
beforeEach(() => {
  vi.clearAllMocks();
  mock.manager = true;
  mock.edit = false;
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
const resyncCalls = () =>
  mock.write.mock.calls.filter(([name]) =>
    String(name).startsWith("socialInboxBackfill:"),
  );
const openResync = () => {
  fireEvent.keyDown(screen.getByTestId("social-resync-menu"), { key: "Enter" });
};
it("shows a manager the resync menu and runs each repair with the exact args", async () => {
  mock.write.mockImplementation(async (name: string) =>
    name === "socialInboxBackfill:resyncContactNames"
      ? { resolved: 2, surnamesRepaired: 1, attemptedButUnresolved: 0, remaining: 0 }
      : { igVehicles: 2, fbVehicles: 1, igHints: 1, fbHints: 0 },
  );
  render(<SocialQueueView />);
  expect(screen.getByRole("heading", { name: "SocialInbox" })).toBeTruthy();
  expect(resyncCalls()).toEqual([]);

  openResync();
  fireEvent.click(await screen.findByTestId("social-resync-names"));
  await waitFor(() =>
    expect(toasts.success).toHaveBeenCalledWith("ResyncNamesSuccess"),
  );
  expect(resyncCalls()).toEqual([["socialInboxBackfill:resyncContactNames", { orgId }]]);

  openResync();
  fireEvent.click(await screen.findByTestId("social-resync-vehicles"));
  await waitFor(() =>
    expect(toasts.success).toHaveBeenCalledWith(
      "ResyncSuccess 3 ResyncLinkedVehicles, 1 ResyncSuggestionsFound.",
    ),
  );
  expect(resyncCalls()).toEqual([
    ["socialInboxBackfill:resyncContactNames", { orgId }],
    ["socialInboxBackfill:resyncEvents", { orgId }],
  ]);
});
it("reports a failed repair without raw error text", async () => {
  mock.write.mockRejectedValue(new Error("backend refused"));
  const original = console.error;
  console.error = () => undefined;
  try {
    render(<SocialQueueView />);
    openResync();
    fireEvent.click(await screen.findByTestId("social-resync-names"));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("ResyncFailed"));
  } finally {
    console.error = original;
  }
});
it("offers a role without approve:requests no resync control and makes no call", () => {
  mock.manager = false;
  render(<SocialQueueView />);
  expect(screen.getByRole("heading", { name: "SocialInbox" })).toBeTruthy();
  expect(screen.queryByTestId("social-resync-menu")).toBeNull();
  expect(screen.queryByRole("button", { name: /resync/i })).toBeNull();
  expect(resyncCalls()).toEqual([]);
});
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

it("previews and regenerates without sending, then attributes only the accepted DM", async () => {
  mock.edit = true;
  mock.write
    .mockResolvedValueOnce({ draftId: "draft1" })
    .mockResolvedValueOnce({ draftId: "draft2" });
  const args = {
    orgId,
    customerId: "customer" as Id<"customers">,
    platform: "instagram" as const,
  };
  render(
    <SocialConversationDialog
      open
      onOpenChange={vi.fn()}
      recipient="Layan"
      conversationKey={{
        ...args,
        conversationKind: "dm",
        conversationPostId: null,
      }}
    />,
  );
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  expect(input.rows).toBe(1);
  expect(
    screen.getByRole("button", { name: "SocialAiSuggestReply" }),
  ).toBeTruthy();
  fireEvent.focus(input);
  expect(input.rows).toBe(2);
  fireEvent.click(screen.getByText("SocialAiSuggestReply"));
  fireEvent.click(await screen.findByText("ChatRegenerate"));
  await waitFor(() =>
    expect(mock.write.mock.calls).toEqual([
      ["aiDrafts:requestDraft", args],
      ["aiDrafts:requestDraft", args],
    ]),
  );
  expect(input.value).toBe("");
  fireEvent.click(await screen.findByText("ChatUseDraft"));
  expect(input.value).toBe("Test drive");
  expect(mock.write).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: /ChatSendDM.*Layan/ }));
  await waitFor(() =>
    expect(mock.write.mock.calls[2]).toEqual([
      "instagramEngagement:sendInstagramDirectMessage",
      {
        orgId,
        customerId: "customer",
        message: "Test drive",
        aiDraftId: "draft2",
      },
    ]),
  );
});
