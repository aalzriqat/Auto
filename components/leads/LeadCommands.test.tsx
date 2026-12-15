import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { LeadDialog } from "./LeadDialog";
import { LeadActivityTrail } from "./LeadActivityTrail";
import { SocialConversationDialog } from "./SocialConversationDialog";
import { LeadWorkspace } from "./LeadWorkspace";
import { useLeadQueue } from "./useLeadQueue";

const fixture = vi.hoisted(() => ({
  permissions: new Set<string>(),
  write: vi.fn(),
  push: vi.fn(),
  read: vi.fn(),
  lead: {
    _id: "l1",
    customerId: "c1",
    vehicleId: "v1",
    assignedUserId: "u1",
    stage: "INTERESTED",
    source: "Instagram",
    _creationTime: 1,
    customerName: "Dana Omar",
    vehicle: {
      _id: "v1",
      year: 2025,
      make: "Kia",
      model: "K5",
      status: "AVAILABLE",
      sellingPrice: 10000,
    },
  },
  dm: true,
  platform: "instagram",
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const command = (ref: never) => (args: unknown) =>
    fixture.write(getFunctionName(ref), args);
  const empty: unknown[] = [];
  return {
    useMutation: command,
    useAction: command,
    usePaginatedQuery: (ref: never, args: unknown) => ({
      results:
        args !== "skip" && getFunctionName(ref) === "leads:list"
          ? [fixture.lead]
          : empty,
      status: "Exhausted",
      loadMore: vi.fn(),
    }),
    useQuery: (ref: never, args: unknown) => {
      if (args === "skip") return;
      const name = getFunctionName(ref);
      fixture.read(name, args);
      switch (name) {
        case "leads:get":
          return {
            ...fixture.lead,
            customer: { firstName: "Dana", lastName: "Omar" },
          };
        case "vehicles:listAll":
          return [fixture.lead.vehicle];
        case "aiDrafts:getAvailability":
          return { enabled: true };
        case "aiDrafts:getDraft":
          return { status: "ready", text: "Hello" };
        case "socialInbox:listEventsForCustomer":
          return (fixture.dm ? ["dm", "comment"] : ["comment"]).map((kind) => ({
            _id: kind,
            platform: fixture.platform,
            kind,
            text: "Hello",
            _creationTime: 1,
          }));
        case "customers:selectorOptions":
        case "leadActivities:listForLead":
        case "orgCustomFields:list":
        case "orgPipelineStages:list":
          return empty;
        default:
          return null;
      }
    },
  };
});
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (p: string) => fixture.permissions.has(p),
  }),
}));
vi.mock("@/components/providers/OrgProvider", () => ({
  useOrg: () => ({ activeOrgId: "org1" }),
}));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ locale: "en", t: (k: string) => k }),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: fixture.push }),
}));
const orgId = "org1" as Id<"organizations">,
  leadId = "l1" as Id<"leads">,
  customerId = "c1" as Id<"customers">;
beforeEach(() => {
  vi.clearAllMocks();
  fixture.write.mockResolvedValue({ draftId: "draft1" });
  fixture.permissions = new Set([
    "view:leads",
    "create:leads",
    "edit:leads",
    "delete:leads",
    "view:users",
    "view:customers",
    "view:vehicles",
    "approve:requests",
  ]);
  fixture.dm = true;
  fixture.platform = "instagram";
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
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const change = (node: HTMLElement, value: string) =>
  fireEvent.change(node, { target: { value } });
async function sent(name: string, args: unknown) {
  await waitFor(() =>
    expect(fixture.write.mock.calls).toStrictEqual([[name, args]]),
  );
}
test.each([false, true])("editor exact payload edit=%s", async (edit) => {
  const { result } = renderHook(() => useLeadQueue());
  render(
    <LeadDialog
      open
      onOpenChange={vi.fn()}
      defaultCustomerId={customerId}
      lead={edit ? result.current.filteredLeads[0] : null}
    />,
  );
  change(screen.getByPlaceholderText("NotesPlaceholder"), "Call tomorrow");
  click(edit ? "SaveChanges" : "AddLead");
  await sent(edit ? "leads:update" : "leads:create", {
    orgId,
    ...(edit ? { leadId } : {}),
    customerId,
    assignedUserId: edit ? "u1" : undefined,
    vehicleId: edit ? "v1" : undefined,
    stage: edit ? "INTERESTED" : "NEW",
    source: edit ? "Instagram" : "Walk-in",
    notes: "Call tomorrow",
  });
});
test.each(["stage", "bulk", "owner", "delete"])(
  "queue command %s",
  async (kind) => {
    const { result } = renderHook(() => useLeadQueue());
    const row = result.current.filteredLeads[0];
    act(() => {
      result.current.toggleLeadSelection(leadId);
      result.current.setLeadToDelete(row);
    });
    await act(async () => {
      const q = result.current;
      if (kind === "owner") q.handleBulkAssignment("u2" as Id<"users">);
      if (kind === "stage") await q.updateLeadStage(leadId, "CONTACTED");
      if (kind === "bulk") q.handleBulkStageChange("CONTACTED");
      if (kind === "delete") await q.handleDelete();
    });
    await sent(kind === "delete" ? "leads:softDelete" : "leads:update", {
      orgId,
      leadId,
      ...(kind === "delete"
        ? {}
        : kind === "owner"
          ? { assignedUserId: "u2" }
          : { stage: "CONTACTED" }),
    });
  },
);
test.each(["delete:leads", "edit:leads", "view:users"])(
  "selection cannot bypass revoked %s",
  async (permission) => {
    const { result, rerender } = renderHook(() => useLeadQueue());
    act(() => {
      result.current.toggleLeadSelection(leadId);
      result.current.setLeadToDelete(result.current.filteredLeads[0]);
    });
    fixture.permissions.delete(permission);
    rerender();
    const q = result.current;
    if (permission === "delete:leads") await q.handleDelete();
    else if (permission === "edit:leads") {
      await q.updateLeadStage(leadId, "NEW");
      q.handleBulkStageChange("NEW");
    } else q.handleBulkAssignment("u2" as Id<"users">);
    expect(fixture.write).not.toHaveBeenCalled();
  },
);
test("save a permanent note", async () => {
  render(<LeadActivityTrail orgId={orgId} leadId={leadId} canAddUpdates />);
  change(screen.getByPlaceholderText("AddUpdatePlaceholder"), "  Called  ");
  click("AddUpdate");
  await sent("leads:addNote", { orgId, leadId, note: "Called" });
});
const conversation = () =>
  render(
    <SocialConversationDialog
      open
      customerId={customerId}
      onOpenChange={vi.fn()}
    />,
  );
test.each(["facebook", "instagram"])("public reply %s", async (platform) => {
  fixture.platform = platform;
  conversation();
  change(screen.getByPlaceholderText("WriteAReply"), "  Thanks  ");
  click("WriteAReply");
  await sent(
    platform +
      "Engagement:replyTo" +
      (platform === "facebook" ? "Facebook" : "Instagram") +
      "Comment",
    { orgId, [platform + "EventId"]: "comment", message: "Thanks" },
  );
});
test.each(["facebook", "instagram"])("private reply %s", async (platform) => {
  fixture.platform = platform;
  conversation();
  change(screen.getByPlaceholderText("WriteAMessage"), "  Hello  ");
  click("SendMessage");
  await sent(
    platform +
      "Engagement:send" +
      (platform === "facebook" ? "Facebook" : "Instagram") +
      "DirectMessage",
    { orgId, customerId, message: "  Hello  " },
  );
});
test("AI suggestion is separate from sending", async () => {
  conversation();
  click("SocialAiSuggestReply");
  await sent("aiDrafts:requestDraft", {
    orgId,
    customerId,
    platform: "instagram",
  });
  await waitFor(() =>
    expect(
      (screen.getByPlaceholderText("WriteAMessage") as HTMLTextAreaElement)
        .value,
    ).toBe("Hello"),
  );
  fixture.write.mockClear();
  click("SendMessage");
  await sent("instagramEngagement:sendInstagramDirectMessage", {
    orgId,
    customerId,
    message: "Hello",
    aiDraftId: "draft1",
  });
});
test("manager links all customer events without inbox thread arguments", async () => {
  conversation();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "SelectVehicle" }), {
    key: "ArrowDown",
  });
  fireEvent.click(screen.getByRole("option", { name: /Kia/ }));
  await sent("socialInbox:setConversationVehicle", {
    orgId,
    customerId,
    vehicleId: "v1",
  });
});
test("without approval and edit permissions neither linker nor AI is mounted", () => {
  fixture.permissions.clear();
  conversation();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "SocialAiSuggestReply" }),
  ).toBeNull();
  expect(fixture.read.mock.calls.map((c) => c[0])).not.toContain(
    "vehicles:listAll",
  );
  expect(fixture.read.mock.calls.map((c) => c[0])).not.toContain(
    "aiDrafts:getAvailability",
  );
});
test.each([
  ["view:sales"],
  ["create:sales"],
  ["create:sales:request"],
  ["view:sales", "create:sales"],
  ["view:sales", "create:sales:request"],
])("workspace quote gate %s %s", (...perms) => {
  fixture.permissions = new Set(perms);
  render(<LeadWorkspace leadId={leadId} />);
  if (perms.length === 1) {
    expect(screen.queryByRole("button", { name: "NewQuote" })).toBeNull();
    expect(screen.queryByRole("button", { name: "LeadConvert" })).toBeNull();
  } else {
    click("NewQuote");
    expect(fixture.push.mock.calls).toStrictEqual([
      ["/org1/sales?leadId=l1&customerId=c1&vehicleId=v1"],
    ]);
    fixture.push.mockClear();
    click("LeadConvert");
    expect(fixture.push.mock.calls).toStrictEqual([
      ["/org1/sales?leadId=l1&customerId=c1&vehicleId=v1"],
    ]);
  }
});

test("workspace stage has the board payload", async () => {
  render(<LeadWorkspace leadId={leadId} />);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "MoveToStage" }), {
    key: "ArrowDown",
  });
  fireEvent.click(screen.getAllByRole("option")[1]);
  await sent("leads:update", { orgId, leadId, stage: "CONTACTED" });
});
test("workspace reader has neither stage control nor draft subscription", () => {
  fixture.permissions.clear();
  render(<LeadWorkspace leadId={leadId} />);
  expect(screen.getByPlaceholderText("LeadReplyTo Dana Omar…")).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(fixture.read.mock.calls.map((c) => c[0])).not.toContain(
    "aiDrafts:getAvailability",
  );
});
test("workspace requires an actual direct thread", () => {
  fixture.dm = false;
  const view = render(<LeadWorkspace leadId={leadId} />);
  expect(screen.queryByPlaceholderText("LeadReplyTo Dana Omar…")).toBeNull();
  fixture.dm = true;
  view.rerender(<LeadWorkspace leadId={leadId} />);
  expect(screen.getByPlaceholderText("LeadReplyTo Dana Omar…")).toBeTruthy();
});
test.each(["instagram", "facebook"])(
  "workspace sends attributed %s reply to this customer",
  async (platform) => {
    fixture.platform = platform;
    render(<LeadWorkspace leadId={leadId} />);
    expect(fixture.read.mock.calls).toContainEqual([
      "socialInbox:listEventsForCustomer",
      { orgId, customerId },
    ]);
    const reply = screen.getByPlaceholderText("LeadReplyTo Dana Omar…");
    expect(
      screen.queryByRole("button", { name: "SocialAiSuggestReply" }),
    ).toBeNull();
    fireEvent.focus(reply);
    expect(fixture.write).not.toHaveBeenCalled();
    click("SocialAiSuggestReply");
    await sent("aiDrafts:requestDraft", { orgId, customerId, platform });
    await screen.findByDisplayValue("Hello");
    fixture.write.mockClear();
    click("LeadSendTo Dana Omar");
    await sent(
      platform === "instagram"
        ? "instagramEngagement:sendInstagramDirectMessage"
        : "facebookEngagement:sendFacebookDirectMessage",
      { orgId, customerId, message: "Hello", aiDraftId: "draft1" },
    );
  },
);
