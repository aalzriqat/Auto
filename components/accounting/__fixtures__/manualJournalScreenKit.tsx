/**
 * Shared fixtures and interaction helpers for the SCRUM-1057 part 4 manual journal screen tests.
 * Not a test file: each suite declares its own literal vi.mock targets and imports these helpers.
 */
import { expect } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { dictionaries } from "@/lib/i18n/dictionaries";

export const en = dictionaries.en as Record<string, string>;
export const ar = dictionaries.ar as Record<string, string>;

export const ACCOUNTS = [
  { _id: "acc_cash", name: "Cash on hand", nameAr: "الصندوق", code: "1100", allowManualPosting: true, active: true },
  { _id: "acc_bank", name: "Bank control", nameAr: "حساب البنوك", code: "1110", allowManualPosting: true, systemKey: "BANK_ACCOUNT", active: true },
  { _id: "acc_sales", name: "Vehicle sales", nameAr: "مبيعات المركبات", code: "4000", allowManualPosting: false, active: true },
  { _id: "acc_usd", name: "Dollar clearing", nameAr: "تسوية الدولار", code: "1150", allowManualPosting: true, currencyRestriction: "USD", active: true },
  { _id: "acc_jod", name: "Dinar clearing", nameAr: "تسوية الدينار", code: "1160", allowManualPosting: true, currencyRestriction: "JOD", active: true },
  { _id: "acc_old", name: "Retired account", nameAr: "حساب متقاعد", code: "9999", allowManualPosting: true, currencyRestriction: "USD", active: false },
];

export const BANKS = [
  { _id: "bank_jod", name: "Main JOD bank", bankName: "Arab Bank", currency: "JOD", isActive: true },
  { _id: "bank_usd", name: "Dollar bank", bankName: "Other Bank", currency: "USD", isActive: true },
  { _id: "bank_off", name: "Closed bank", bankName: "Old Bank", currency: "JOD", isActive: false },
];

export function pendingDraft(over: Record<string, unknown> = {}) {
  return {
    _id: "draft_1",
    memo: "Pending draft",
    creatorName: "Someone Else",
    createdBy: "user_other",
    accountingDate: 1726531200000,
    // SCRUM-1142: a draft carries the currency its amounts were saved in; a test of an old draft passes `currency: undefined`.
    currency: "JOD",
    lines: [
      { accountId: "acc_cash", debitMinor: 5000, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 5000 },
    ],
    ...over,
  };
}

export function pendingReversal(over: Record<string, unknown> = {}) {
  return {
    requestId: "req_1",
    journalEntryId: "je_1",
    journalNumber: "JE-000042",
    journalMemo: "Posted to the wrong account",
    accountingDate: 1726531200000,
    reversalDate: 1727740800000,
    reason: "Wrong account",
    requestedBy: "user_other",
    requesterName: "Requester Rana",
    requestedAt: 1727000000000,
    ...over,
  };
}

/** Radix Select needs these in jsdom. */
export function installPointerStubs() {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
}

export function openCreateDialog() {
  fireEvent.click(screen.getByTestId("new-manual-journal-btn"));
}

export function setMemo(text: string) {
  fireEvent.change(screen.getByTestId("manual-journal-memo"), { target: { value: text } });
}

export function setDate(value: string) {
  fireEvent.change(screen.getByTestId("manual-journal-accounting-date"), { target: { value: value } });
}

export function setAmount(index: number, value: string) {
  fireEvent.change(screen.getByTestId(`journal-line-amount-${index}`), { target: { value } });
}

/** Picks an option in a SearchableSelect trigger by its visible name. */
export async function pickOption(triggerTestId: string, name: RegExp | string) {
  fireEvent.click(screen.getByTestId(triggerTestId));
  fireEvent.click(await screen.findByRole("option", { name }));
}

export async function setSideCredit(index: number, optionName = "Credit") {
  fireEvent.pointerDown(screen.getByTestId(`journal-line-side-${index}`), { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("option", { name: optionName }));
}

export async function submitCreate() {
  const button = screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}
