import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1057 part 4 (ADR D8): text of the manual journal screen: bank picker, warnings, reversal request, approve and dismiss. */
const messages = defineBilingualMessages({
  ManualJournalMemoRequired: ["Enter the reason for this entry.", "أدخل سبب هذا القيد."],
  ManualJournalDateRequired: ["Choose the accounting date.", "اختر التاريخ المحاسبي."],
  ManualJournalAccountRequired: ["Choose an account.", "اختر الحساب."],
  ManualJournalAmountPositive: ["Enter an amount greater than zero.", "أدخل مبلغاً أكبر من صفر."],
  ManualJournalDateHint: [
    "The date the entry belongs to. It must fall in an open period; the system checks this when the entry is approved.",
    "التاريخ الذي ينتمي إليه القيد. يجب أن يقع في فترة مفتوحة، ويتحقق النظام من ذلك عند اعتماد القيد.",
  ],
  ManualJournalSearchAccounts: ["Search accounts", "ابحث في الحسابات"],
  ManualJournalSystemPostedTag: ["System-posted", "يرحَّل من النظام"],
  ManualJournalAccountWarning: [
    "This account is normally posted by the system, not by hand. A manual line here is allowed, but reconciliations will show it as a separate manual amount, and a later system posting may book the same thing again.",
    "هذا الحساب يرحَّل عادةً من النظام لا يدوياً. يُسمح بقيد يدوي عليه، لكن التسويات ستُظهره كمبلغ يدوي مستقل، وقد يسجّل ترحيل لاحق من النظام الشيء نفسه مرة أخرى.",
  ],
  ManualJournalBank: ["Bank account", "الحساب البنكي"],
  ManualJournalSelectBank: ["Select bank account", "اختر الحساب البنكي"],
  ManualJournalSearchBanks: ["Search bank accounts", "ابحث في الحسابات البنكية"],
  ManualJournalBankRequired: ["Choose the bank account for this line.", "اختر الحساب البنكي لهذا البند."],
  ManualJournalBankHint: [
    "A line on the bank control account must name the bank it moves.",
    "البند على حساب الرقابة البنكي يجب أن يحدد البنك الذي يتحرك.",
  ],
  ManualJournalNoBanks: [
    "There is no active bank account. Add one under Bank accounts first.",
    "لا يوجد حساب بنكي نشط. أضف حساباً من تبويب الحسابات البنكية أولاً.",
  ],
  ManualJournalBanksNoAccess: [
    "Your role cannot view bank accounts, so a bank cannot be chosen here.",
    "دورك لا يسمح بعرض الحسابات البنكية، لذلك لا يمكن اختيار بنك هنا.",
  ],
  ManualJournalCurrency: ["Journal currency", "عملة القيد"],
  ManualJournalMixedCurrency: [
    "These lines use different currencies, so the journal cannot be posted. All accounts with a currency restriction and all banks on the journal must share one currency.",
    "تستخدم هذه البنود عملات مختلفة، لذلك لا يمكن ترحيل القيد. يجب أن تتفق عملة كل الحسابات المقيّدة بعملة وكل البنوك في القيد.",
  ],
  ManualJournalUnsupportedCurrency: [
    "The currency of this journal is not supported, so its amounts cannot be scaled safely.",
    "عملة هذا القيد غير مدعومة، لذلك لا يمكن ضبط مبالغه بأمان.",
  ],
  ManualJournalAmountInvalid: [
    "Enter the amount as digits with an optional decimal point, for example 1250.500. Do not use commas or signs.",
    "أدخل المبلغ أرقاماً مع فاصلة عشرية اختيارية، مثل 1250.500. لا تستخدم الفواصل أو الإشارات.",
  ],
  ManualJournalAmountTooLarge: [
    "This amount, or the total, is too large to record exactly. Split it into more than one journal.",
    "هذا المبلغ أو المجموع أكبر من أن يُسجَّل بدقة. قسّمه على أكثر من قيد.",
  ],
  ManualJournalAmountPrecision: [
    "This amount has more decimal places than the journal currency allows.",
    "لهذا المبلغ منازل عشرية أكثر مما تسمح به عملة القيد.",
  ],
  ManualJournalCurrencyDrifted: [
    "The currency of this journal changed from {from} to {to} while you were entering it, so the amounts you typed would be read in {to}. Check the amounts and confirm them in {to}, or clear them and enter them again.",
    "تغيّرت عملة هذا القيد من {from} إلى {to} أثناء إدخالك له، لذلك ستُقرأ المبالغ التي كتبتها بعملة {to}. راجع المبالغ وأكّدها بعملة {to}، أو امسحها وأدخلها من جديد.",
  ],
  ManualJournalCurrencyUndetermined: [
    "The currency of this journal cannot be determined right now, so the amounts you entered in {currency} are locked. Fix the lines so one currency applies again, or clear the amounts.",
    "تعذّر تحديد عملة هذا القيد الآن، لذلك المبالغ التي أدخلتها بعملة {currency} مقفلة. عدّل البنود لتعود عملة واحدة، أو امسح المبالغ.",
  ],
  ManualJournalCurrencyDriftClear: ["Clear the amounts", "مسح المبالغ"],
  ManualJournalCurrencyDriftConfirm: ["Confirm the amounts in {currency}", "تأكيد المبالغ بعملة {currency}"],
  ManualJournalDraftCurrencyNotRecorded: [
    "Currency not recorded: this draft was prepared before its currency was saved, so its amounts are not shown and it cannot be approved. Reject it and re-enter the journal.",
    "العملة غير مسجّلة: أُعدّت هذه المسودة قبل حفظ عملتها، لذلك لا تُعرض مبالغها ولا يمكن اعتمادها. ارفضها وأعد إدخال القيد.",
  ],
  ManualJournalOrgCurrencyLoading: [
    "Loading the organization currency. The journal currency is not known yet.",
    "جارٍ تحميل عملة المنشأة. عملة القيد غير معروفة بعد.",
  ],
  ManualJournalOrgCurrencyUnknown: [
    "The organization currency cannot be read with your access, so the journal currency is not known. Choose an account that is restricted to a currency, or ask an administrator.",
    "تعذّرت قراءة عملة المنشأة بصلاحياتك، لذلك عملة القيد غير معروفة. اختر حساباً مقيّداً بعملة، أو اطلب المساعدة من المسؤول.",
  ],
  ManualJournalRemoveLine: ["Remove line", "حذف البند"],
  ManualJournalAmount: ["Amount", "المبلغ"],
  ManualJournalBankOnDraft: ["Bank", "البنك"],

  PendingManualJournalReversals: ["Reversals awaiting approval", "عكوس بانتظار الموافقة"],
  PendingManualJournalReversalsDesc: [
    "A posted manual journal is undone by one mirrored journal, requested by one finance user and approved by another.",
    "يُلغى القيد اليدوي المرحَّل بقيد معاكس واحد، يطلبه مستخدم مالي ويعتمده مستخدم آخر.",
  ],
  NoPendingManualJournalReversals: ["No reversals are waiting for approval.", "لا توجد عكوس بانتظار الموافقة."],
  ManualJournalReversalOf: ["Reversal of", "عكس القيد"],
  ManualJournalReversalDate: ["Reversal date", "تاريخ العكس"],
  ManualJournalReversalDateHint: [
    "On or after the journal's accounting date, in an open period.",
    "في تاريخ القيد المحاسبي أو بعده، ضمن فترة مفتوحة.",
  ],
  ManualJournalReversalReason: ["Reason (up to 500 characters)", "السبب (حتى 500 حرف)"],
  ManualJournalReversalReasonPlaceholder: ["Why this journal is being reversed", "سبب عكس هذا القيد"],
  ManualJournalReversalReasonRequired: ["Enter a reason of 1 to 500 characters.", "أدخل سبباً من 1 إلى 500 حرف."],
  ManualJournalReversalDateRequired: ["Choose the reversal date.", "اختر تاريخ العكس."],
  ManualJournalRequestReversal: ["Request reversal", "طلب عكس القيد"],
  ManualJournalRequestReversalTitle: ["Request reversal of a manual journal", "طلب عكس قيد يدوي"],
  ManualJournalRequestReversalDesc: [
    "The journal stays posted until another finance user approves the reversal.",
    "يبقى القيد مرحَّلاً إلى أن يوافق مستخدم مالي آخر على العكس.",
  ],
  ManualJournalSubmitReversalRequest: ["Send for approval", "إرسال للموافقة"],
  ManualJournalReversalRequested: [
    "Reversal requested. Another finance user must approve it.",
    "تم طلب العكس. يجب أن يوافق عليه مستخدم مالي آخر.",
  ],
  ManualJournalReversalApproved: ["Reversal approved and posted.", "تمت الموافقة على العكس وترحيله."],
  ManualJournalReversalDismissed: ["Reversal request dismissed. The journal stays posted.", "تم إغلاق طلب العكس. يبقى القيد مرحَّلاً."],
  ManualJournalDismissReversal: ["Dismiss request", "إغلاق الطلب"],
  ManualJournalReversalOwnNotice: [
    "You requested this reversal, so another finance user must approve it.",
    "أنت من طلب هذا العكس، لذلك يجب أن يوافق عليه مستخدم مالي آخر.",
  ],
  ManualJournalReversalRequestedBy: ["Requested by", "طلبه"],
  ManualJournalReversalLegacy: [
    "This manual journal was posted before manual journals recorded an accounting event, so it cannot be reversed here. Correct it with a new opposite journal.",
    "رُحِّل هذا القيد اليدوي قبل أن تُسجَّل القيود اليدوية كحدث محاسبي، لذلك لا يمكن عكسه من هنا. صحّحه بقيد معاكس جديد.",
  ],
});

export const manualJournalScreenEn = messages.en;
export const manualJournalScreenAr = messages.ar;
