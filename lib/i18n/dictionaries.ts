import { commonEn, commonAr } from "./domains/common";
import { dashboardEn, dashboardAr } from "./domains/dashboard";
import { vehiclesEn, vehiclesAr } from "./domains/vehicles";
import { customersEn, customersAr } from "./domains/customers";
import { leadsEn, leadsAr } from "./domains/leads";
import { salesEn, salesAr } from "./domains/sales";
import { financeCockpitErrors } from "./domains/financeCockpitErrors";
import { settingsEn, settingsAr } from "./domains/settings";
import { expensesEn, expensesAr } from "./domains/expenses";
import { reportsEn, reportsAr } from "./domains/reports";
import { chatEn, chatAr } from "./domains/chat";
import { socialInboxEn, socialInboxAr } from "./domains/socialInbox";
import { socialSmartReplyEn, socialSmartReplyAr } from "./domains/socialSmartReply";
import { notificationsEn, notificationsAr } from "./domains/notifications";
import { messagesEn, messagesAr } from "./domains/messages";
import { marketplaceEn, marketplaceAr } from "./domains/marketplace";
import { payrollEn, payrollAr } from "./domains/payroll";
import { supportInboxEn, supportInboxAr } from "./domains/supportInbox";
import { suppliersEn, suppliersAr } from "./domains/suppliers";
import { chartOfAccountsEn, chartOfAccountsAr } from "./domains/chartOfAccounts";
import { aiAdminEn, aiAdminAr } from "./domains/aiAdmin";
import { expenseAssistantEn, expenseAssistantAr } from "./domains/expenseAssistant";
import { treasuryEn, treasuryAr } from "./domains/treasury";
import { journalEn, journalAr } from "./domains/journal";
import { cashFlowEn, cashFlowAr } from "./domains/cashFlow";
import { prepaidReclassificationEn, prepaidReclassificationAr } from "./domains/prepaidReclassification";
import { prepaidReclassificationErrorsEn, prepaidReclassificationErrorsAr } from "./domains/prepaidReclassificationErrors";
import { openingExpensePrepaidErrorsEn, openingExpensePrepaidErrorsAr } from "./domains/openingExpensePrepaidErrors";
import { manualJournalCurrencyErrorsEn, manualJournalCurrencyErrorsAr } from "./domains/manualJournalCurrencyErrors";
import { openingExpensePrepaidEn, openingExpensePrepaidAr } from "./domains/openingExpensePrepaid";
import { preSystemRecognitionErrorsEn, preSystemRecognitionErrorsAr } from "./domains/preSystemRecognitionErrors";
import { preSystemRecognitionEn, preSystemRecognitionAr } from "./domains/preSystemRecognition";
import { postCutoverCorrectionErrorsEn, postCutoverCorrectionErrorsAr } from "./domains/postCutoverCorrectionErrors";
import { scrum1082ErrorsEn, scrum1082ErrorsAr } from "./domains/scrum1082Errors";
import { scrum1083ErrorsEn, scrum1083ErrorsAr } from "./domains/scrum1083Errors";
import { manualJournalScreenEn, manualJournalScreenAr } from "./domains/manualJournalScreen";
import { cashBalanceApprovalErrorsEn, cashBalanceApprovalErrorsAr } from "./domains/cashBalanceApprovalErrors";
import { cashDealBalanceEn, cashDealBalanceAr } from "./domains/cashDealBalance";

export type Locale = "en" | "ar";

const en = {
  ...commonEn,
  NavWorkspaces: "Workspaces",
  NavFindPage: "Find a page",
  NavMatches: "Matching pages",
  NavShortcuts: "Quick access",
  ...dashboardEn,
  ...vehiclesEn,
  ...customersEn,
  ...leadsEn,
  ...salesEn,
  ...financeCockpitErrors.en,
  ...settingsEn,
  ...expensesEn,
  ...reportsEn,
  ...chatEn,
  ...socialInboxEn,
  ...socialSmartReplyEn,
  ...notificationsEn,
  ...messagesEn,
  ...marketplaceEn,
  ...payrollEn,
  ...supportInboxEn,
  ...suppliersEn,
  ...chartOfAccountsEn,
  ...aiAdminEn,
  ...expenseAssistantEn,
  ...treasuryEn,
  ...journalEn,
  ...cashFlowEn,
  ...prepaidReclassificationEn,
  ...prepaidReclassificationErrorsEn,
  ...preSystemRecognitionErrorsEn,
  ...preSystemRecognitionEn,
  ...openingExpensePrepaidErrorsEn,
  ...manualJournalCurrencyErrorsEn,
  ...openingExpensePrepaidEn,
  ...postCutoverCorrectionErrorsEn,
  ...scrum1082ErrorsEn,
  ...scrum1083ErrorsEn,
  ...manualJournalScreenEn,
  ...cashBalanceApprovalErrorsEn,
  ...cashDealBalanceEn,
};

/**
 * Typed as `typeof en` rather than cast to it.
 *
 * This was `} as unknown as typeof en`, and that cast is what let the two
 * dictionaries drift: it told the compiler to stop checking, so a key added to
 * English with no Arabic counterpart was silently legal. `t` falls back to the
 * English string when Arabic has no entry, so the result is English text inside
 * an otherwise Arabic RTL screen — no error, nothing in the console. Eight keys
 * had accumulated that way, one of them the validation message a salesperson
 * sees when a quote exceeds the finance company's limit.
 *
 * An annotation instead of a cast makes a missing Arabic translation a
 * compile-time error at the point it is introduced. It is
 * `Record<keyof typeof en, string>` rather than `typeof en` because some domain
 * dictionaries are `as const`, which would otherwise require each Arabic string
 * to equal the English literal — key parity is the property worth enforcing, not
 * value identity. Spread properties are exempt from excess-property checking, so
 * an Arabic-only leftover is still tolerated — and harmless, since `t`'s
 * parameter type is derived from `en`, which makes such a key unreachable.
 */
const ar: Record<keyof typeof en, string> = {
  ...commonAr,
  NavWorkspaces: "مساحات العمل",
  NavFindPage: "ابحث عن صفحة",
  NavMatches: "الصفحات المطابقة",
  NavShortcuts: "وصول سريع",
  ...dashboardAr,
  ...vehiclesAr,
  ...customersAr,
  ...leadsAr,
  ...salesAr,
  ...financeCockpitErrors.ar,
  ...settingsAr,
  ...expensesAr,
  ...reportsAr,
  ...chatAr,
  ...socialInboxAr,
  ...socialSmartReplyAr,
  ...notificationsAr,
  ...messagesAr,
  ...marketplaceAr,
  ...payrollAr,
  ...supportInboxAr,
  ...suppliersAr,
  ...chartOfAccountsAr,
  ...aiAdminAr,
  ...expenseAssistantAr,
  ...treasuryAr,
  ...journalAr,
  ...cashFlowAr,
  ...prepaidReclassificationAr,
  ...prepaidReclassificationErrorsAr,
  ...preSystemRecognitionErrorsAr,
  ...preSystemRecognitionAr,
  ...openingExpensePrepaidErrorsAr,
  ...manualJournalCurrencyErrorsAr,
  ...openingExpensePrepaidAr,
  ...postCutoverCorrectionErrorsAr,
  ...scrum1082ErrorsAr,
  ...scrum1083ErrorsAr,
  ...manualJournalScreenAr,
  ...cashBalanceApprovalErrorsAr,
  ...cashDealBalanceAr,
};

export const dictionaries = {
  en,
  ar,
};

export function getDictionary(locale: Locale) {
  return dictionaries[locale];
}

/**
 * Every key the dictionaries actually define.
 *
 * Components that take a `t` prop should type it as `Translate` rather than
 * `(key: string) => string`. The loose form silently accepts a key that does
 * not exist, and `t` returns the key itself when it can't resolve one — so a
 * typo ships as raw text on screen (that is how "ExportPDF" ended up rendering
 * as a button label and "MessagesExpand" as an aria-label).
 */
export type TranslationKey = keyof typeof en;
export type Translate = (key: TranslationKey) => string;
// force reload 
