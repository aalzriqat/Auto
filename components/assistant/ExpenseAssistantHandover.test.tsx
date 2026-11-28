/**
 * SCRUM-1039 round 1: Enter is the assistant panel's send key, and a ready
 * proposal opens the expense form by itself. A key the person is still
 * pressing (or presses again while "Reading your message…" shows) must not
 * land in the form and save it: between the panel's send key and an expense
 * being created there has to be a deliberate action inside the form.
 *
 * `press` dispatches a real keydown/keyup to whatever has focus and, when the
 * keydown is not cancelled, performs the browser's default action for the
 * elements this form uses (HTML "implicit submission": Enter in a text field
 * clicks the form's default button; Enter/Space activate a button).
 * @testing-library/user-event is not a dependency of this package, so the
 * default action is modelled here. jsdom has no layout: nothing is rendered.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { dictionaries } from "@/lib/i18n/dictionaries";

const stubs = vi.hoisted(() => ({
  view: undefined as unknown,
  request: undefined as unknown as ReturnType<typeof vi.fn>,
  create: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_d1039" }) }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      if (name === "aiAssistant:getExpenseProposal") return stubs.view;
      if (name === "vehicles:listAll") return [];
      if (name === "orgSettings:get") return { currency: "JOD" };
      return undefined;
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref);
      if (name === "aiAssistant:requestExpenseProposal") return stubs.request;
      if (name === "expenses:create") return stubs.create;
      if (name === "expenses:update") return vi.fn();
      throw new Error(`unexpected mutation ${name}`);
    },
  };
});

import { LanguageProvider } from "@/components/providers/LanguageProvider";
import { ExpenseDialog } from "@/components/expenses/ExpenseDialog";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { ExpenseAssistant } from "./ExpenseAssistant";
import { closeExpenseAssistant, openExpenseAssistant } from "./expenseAssistantStore";

type Locale = "en" | "ar";
const copy = (locale: Locale) => dictionaries[locale] as Record<string, string>;
const TITLE_PLACEHOLDER = "e.g. Brake pad replacement";
const READY = {
  status: "ready",
  proposal: { amount: 120, category: "RENT", date: "2026-11-28", title: "Office rent", vendorName: "Al Noor", paymentMethod: "CASH" },
} as const;

const FORM_CONTROLS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON"]);

/** One key, as a browser delivers it to the focused element (see the file header). */
function press(key: "Enter" | " ") {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const notCancelled = fireEvent.keyDown(target, { key });
  if (notCancelled) {
    if (key === "Enter" && target instanceof HTMLInputElement && target.form) {
      const defaultButton = target.form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
      if (defaultButton && !defaultButton.disabled) defaultButton.click();
    } else if (target instanceof HTMLButtonElement && !target.disabled) {
      target.click();
    }
  }
  fireEvent.keyUp(target, { key });
}

/** Let React, the form's async validation and Radix's focus timers run. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function Tree() {
  return (
    <LanguageProvider>
      <button type="button" onClick={(event) => openExpenseAssistant(event.currentTarget)}>
        opener
      </button>
      <ExpenseAssistant />
      <Toaster />
    </LanguageProvider>
  );
}

async function openPanel(locale: Locale) {
  localStorage.setItem("autoflow-locale", locale);
  const view = render(<Tree />);
  await act(async () => {});
  const opener = screen.getByRole("button", { name: "opener" });
  opener.focus();
  fireEvent.click(opener);
  const box = (await screen.findByRole("textbox", { name: copy(locale).ExpenseAssistantMessageLabel })) as HTMLTextAreaElement;
  await waitFor(() => expect(document.activeElement).toBe(box));
  return { box, opener, rerender: () => view.rerender(<Tree />) };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  stubs.view = undefined;
  stubs.request = vi.fn().mockResolvedValue({ proposalId: "proposal_d1" });
  stubs.create = vi.fn().mockResolvedValue("expense_new");
});

afterEach(() => {
  act(() => closeExpenseAssistant());
  toast.dismiss();
  vi.unstubAllGlobals();
});

describe("A key pressed in the assistant panel never saves the form it opens", () => {
  test.each(["en", "ar"] as const)("%s: Enter sends, the proposal opens the form, a second Enter saves nothing and focus is on the notice", async (locale) => {
    const { box, rerender } = await openPanel(locale);
    const c = copy(locale);
    fireEvent.change(box, { target: { value: "paid 120 JOD office rent today in cash to Al Noor" } });
    press("Enter");
    await waitFor(() => expect(stubs.request).toHaveBeenCalledTimes(1));
    await settle();

    stubs.view = READY;
    rerender();
    const form = await screen.findByRole("dialog", { name: c.RecordExpense });
    await waitFor(() => expect((screen.getByPlaceholderText(TITLE_PLACEHOLDER) as HTMLInputElement).value).toBe("Office rent"));
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));

    press("Enter");
    await settle();
    expect(stubs.create).not.toHaveBeenCalled();
    const focused = document.activeElement as HTMLElement;
    expect(FORM_CONTROLS.has(focused.tagName)).toBe(false);
    // The notice element itself, not the dialog that merely contains its text.
    const notice = document.querySelector("[data-expense-assistant-notice]");
    expect(notice).not.toBeNull();
    expect(focused).toBe(notice);
    expect(focused.textContent).toContain(c.ExpenseAssistantNoticeTitle);
    expect(screen.getByRole("dialog", { name: c.RecordExpense })).toBeTruthy();
  });

  test("Enter pressed again and again across the handover (while reading, as it becomes ready, as the form opens) saves nothing", async () => {
    const { box, rerender } = await openPanel("en");
    fireEvent.change(box, { target: { value: "paid 120 JOD office rent today in cash to Al Noor" } });
    press("Enter");
    await waitFor(() => expect(stubs.request).toHaveBeenCalledTimes(1));
    press("Enter");
    await settle();
    press("Enter");

    stubs.view = READY;
    rerender();
    press("Enter");
    await settle();
    press("Enter");
    press(" ");
    await screen.findByRole("dialog", { name: dictionaries.en.RecordExpense });
    for (let i = 0; i < 3; i += 1) {
      await settle();
      press("Enter");
    }
    press(" ");
    await settle();
    expect(stubs.create).not.toHaveBeenCalled();
    expect(stubs.request).toHaveBeenCalledTimes(1);
    const form = screen.getByRole("dialog", { name: dictionaries.en.RecordExpense });
    expect(form.contains(document.activeElement)).toBe(true);
    expect(FORM_CONTROLS.has((document.activeElement as HTMLElement).tagName)).toBe(false);
    expect(screen.queryByRole("dialog", { name: dictionaries.en.ExpenseAssistantTitle })).toBeNull();
  });

  test("the opener is not focused between the panel closing and the form opening, and gets focus back when the form closes", async () => {
    const { box, opener, rerender } = await openPanel("en");
    let openerFocused = 0;
    opener.addEventListener("focus", () => { openerFocused += 1; });
    fireEvent.change(box, { target: { value: "paid 120 JOD office rent today in cash to Al Noor" } });
    press("Enter");
    await waitFor(() => expect(stubs.request).toHaveBeenCalledTimes(1));
    await settle();
    stubs.view = READY;
    rerender();
    const form = await screen.findByRole("dialog", { name: dictionaries.en.RecordExpense });
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));
    expect(openerFocused).toBe(0);

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(stubs.create).not.toHaveBeenCalled();
  });

  test("control: after the person moves into the Title field, Enter saves once with the visible values", async () => {
    const { box, rerender } = await openPanel("en");
    fireEvent.change(box, { target: { value: "paid 120 JOD office rent today in cash to Al Noor" } });
    press("Enter");
    await waitFor(() => expect(stubs.request).toHaveBeenCalledTimes(1));
    await settle();
    stubs.view = READY;
    rerender();
    const form = await screen.findByRole("dialog", { name: dictionaries.en.RecordExpense });
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));

    // The deliberate step: Tab or a click puts focus in the field.
    const title = screen.getByPlaceholderText(TITLE_PLACEHOLDER) as HTMLInputElement;
    act(() => title.focus());
    press("Enter");
    await waitFor(() => expect(stubs.create).toHaveBeenCalledTimes(1));
    expect(stubs.create.mock.calls[0][0]).toMatchObject({ title: "Office rent", amount: 120, category: "RENT", paymentMethod: "CASH", status: "PAID" });
  });
});

describe("The expense form opened by its own button keeps its focus and Enter behaviour", () => {
  function renderPlainDialog(expense?: Doc<"expenses">) {
    localStorage.setItem("autoflow-locale", "en");
    return render(
      <LanguageProvider>
        <ExpenseDialog open onOpenChange={() => undefined} expense={expense} />
        <Toaster />
      </LanguageProvider>,
    );
  }

  test("create: the Title field has focus and Enter in it submits the filled form", async () => {
    renderPlainDialog();
    const title = (await screen.findByPlaceholderText(TITLE_PLACEHOLDER)) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(title));
    fireEvent.change(title, { target: { value: "Car wash" } });
    fireEvent.change(screen.getByPlaceholderText("250"), { target: { value: "10" } });
    act(() => title.focus());
    press("Enter");
    await waitFor(() => expect(stubs.create).toHaveBeenCalledTimes(1));
    expect(stubs.create.mock.calls[0][0]).toMatchObject({ title: "Car wash", amount: 10 });
  });

  test("edit: the Title field has focus", async () => {
    const expense: Doc<"expenses"> = {
      _id: "expense_d1" as Id<"expenses">, _creationTime: 0, orgId: "org_d1039" as Id<"organizations">,
      title: "Stored title", amount: 40, date: Date.UTC(2026, 0, 5), category: "OFFICE", status: "PENDING", paymentMethod: "CASH",
    };
    renderPlainDialog(expense);
    const title = (await screen.findByPlaceholderText(TITLE_PLACEHOLDER)) as HTMLInputElement;
    await waitFor(() => expect(title.value).toBe("Stored title"));
    await waitFor(() => expect(document.activeElement).toBe(title));
  });
});
