"use client";

import { useLanguage } from "@/components/providers/LanguageProvider";
import type { ExpenseProposalValues } from "./expense.schema";
import { unsupportedProposalFields } from "./newExpenseFormValues";

const NOTICE_SELECTOR = "[data-expense-assistant-notice]";

/**
 * The dialog's open-autofocus handler for a form the assistant filled.
 *
 * The form opens by itself while the staff member may still be pressing the
 * assistant's send key (Enter). Radix would focus the first field, and Enter in
 * a field submits the form, so a carried key could record a paid expense nobody
 * read (ADR invariant I1). Focus goes to the notice instead, which is not a
 * control: no key pressed there submits anything, and saving needs the staff
 * member to Tab or click into the form first.
 *
 * WAI-ARIA APG, Dialog (Modal) pattern: when focusing the first interactive
 * element is not right, "it is advisable to add tabindex="-1" to a static
 * element at the start of the content and initially focus that element."
 *
 * Always cancels Radix's default; if the notice is missing it leaves focus on
 * the dialog itself, never on a field.
 */
export function focusAssistantNotice(event: Event) {
  event.preventDefault();
  const dialog = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const notice = dialog?.querySelector<HTMLElement>(NOTICE_SELECTOR);
  (notice ?? dialog)?.focus();
}

/**
 * The check-before-saving notice at the top of an expense form the assistant
 * filled (SCRUM-1039). It is rendered inside the dialog's description, so a
 * screen reader reads it with the title when the form opens, and it has no close
 * control: it stays for as long as the form is open. It takes the form's
 * initial focus (see `focusAssistantNotice`), so it is focusable by script only.
 *
 * Spans with `block` rather than divs and paragraphs, because the description
 * element is itself a paragraph.
 */
export function ExpenseAssistantNotice({ proposal }: { proposal: ExpenseProposalValues }) {
  const { t } = useLanguage();
  const unsupported = unsupportedProposalFields(proposal);
  return (
    <span
      tabIndex={-1}
      data-expense-assistant-notice=""
      className="mt-3 block rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-start text-sm text-amber-900 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="block font-medium">{t("ExpenseAssistantNoticeTitle")}</span>
      {unsupported.category && <span className="mt-1 block">{t("ExpenseAssistantNoticeCategory")}</span>}
      {unsupported.paymentMethod && <span className="mt-1 block">{t("ExpenseAssistantNoticePaymentMethod")}</span>}
    </span>
  );
}
