import { defineBilingualMessages } from "../defineBilingualMessages";

/**
 * SCRUM-1142: refusals of a manual journal whose saved currency and the live currency disagree. The English must equal the
 * text thrown by convex/utils/manualJournalSnapshot.ts once its {placeholders} are filled (pinned by
 * lib/i18n/manualJournalCurrencyErrors.test.ts). The Arabic is for the owner's review.
 */
const messages = defineBilingualMessages({
  ServerError_MANUAL_JOURNAL_CURRENCY_CHANGED: [
    "This journal was saved in {savedCurrency}, but it would now post in {currentCurrency} because the currency of an account on it, or of the organization, changed after it was prepared. Nothing was posted and the draft is unchanged. Reject it, then enter the journal again.",
    "حُفظ هذا القيد بعملة {savedCurrency}، لكنه سيُرحَّل الآن بعملة {currentCurrency} لأن عملة أحد حساباته أو عملة المنشأة تغيّرت بعد إعداده. لم يُرحَّل أي شيء ولم تتغيّر المسودة. ارفضها ثم أدخل القيد من جديد.",
  ],
  ServerError_MANUAL_JOURNAL_CURRENCY_UNRECORDED: [
    "This manual journal was prepared before its currency was recorded, so its amounts cannot be safely posted. Nothing was posted. Reject it and enter the journal again.",
    "أُعدّ هذا القيد اليدوي قبل تسجيل عملته، لذلك لا يمكن ترحيل مبالغه بأمان. لم يُرحَّل أي شيء. ارفضه وأدخل القيد من جديد.",
  ],
  ServerError_MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED: [
    "These amounts were entered in {enteredCurrency}, but this journal would be saved in {currentCurrency}. Nothing was saved. Reload the form and enter the amounts again.",
    "أُدخلت هذه المبالغ بعملة {enteredCurrency}، لكن القيد سيُحفظ بعملة {currentCurrency}. لم يُحفظ أي شيء. أعد تحميل النموذج وأدخل المبالغ من جديد.",
  ],
  ServerError_MANUAL_JOURNAL_CURRENCY_MIXED: [
    "All manual journal lines must use the same currency.",
    "يجب أن تكون جميع بنود القيد اليدوي بالعملة نفسها.",
  ],
  ServerError_ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT: [
    "The organization currency cannot be changed while a manual journal is waiting for approval. Its amounts are saved in the currency they were entered in, so the change is refused while it is pending. Approving it posts ledger entries, and posted entries lock the organization currency for good, so only rejecting it makes the change possible. A finance user other than the person who prepared it must reject it (an organization with one finance user needs a second one for this). Then change the currency.",
    "لا يمكن تغيير عملة المنشأة بينما ينتظر قيد يدوي الاعتماد. فمبالغه محفوظة بالعملة التي أُدخلت بها، لذلك يُرفض التغيير ما دام القيد معلّقاً. واعتماد القيد يرحّل قيوداً إلى دفتر الأستاذ، والقيود المرحَّلة تُقفل عملة المنشأة نهائياً، فلا يتيح تغيير العملة إلا رفضُ القيد. يجب أن يرفضه مستخدم مالي آخر غير من أعدّه (والمنشأة التي فيها مستخدم مالي واحد تحتاج مستخدماً ثانياً لذلك). بعدها غيّر العملة.",
  ],
});

export const manualJournalCurrencyErrorsEn = messages.en;
export const manualJournalCurrencyErrorsAr = messages.ar;
