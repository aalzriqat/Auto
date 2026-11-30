import { defineBilingualMessages } from "../../defineBilingualMessages";

/**
 * SCRUM-1067: the approval letter of a finance company that is not set up in the system ("Other"). Its figures are
 * the approved amount, the company's name and what the dealership sends it, typed off the letter. The coded server
 * refusals for this flow are in settlementErrors.ts (and DEAL_ECONOMICS_FORWARD_LIVE in common.ts); the stage blocker
 * `BlockerNoApprovalLetter` is in dealCockpit.ts.
 */
export const manualFinanceLetterMessages = defineBilingualMessages({
  ManualLetterHeading: ["Finance company's approval letter", "كتاب موافقة شركة التمويل"],
  ManualLetterIntro: [
    "This finance company is not set up in the system. Its figures come from its approval letter: the amount it approved, its name, and what the dealership sends it.",
    "شركة التمويل هذه غير مُعدّة في النظام. أرقامها تأتي من كتاب موافقتها: المبلغ الموافق عليه، واسم الشركة، وما يرسله المعرض إليها.",
  ],
  ManualLetterQuotationLabel: ["Calculated quotation", "عرض السعر المحسوب"],
  ManualLetterQuotationNotApplicable: [
    "Not applicable: a company that is not set up has no calculated quotation.",
    "لا ينطبق: لا يوجد عرض سعر محسوب لشركة غير مُعدّة في النظام.",
  ],
  ManualLetterFinancierLabel: ["Finance company (as on the letter)", "شركة التمويل (كما في الكتاب)"],
  ManualLetterApprovedLabel: ["Approved amount on the letter", "المبلغ الموافق عليه في الكتاب"],
  ManualLetterDealerSendsLabel: ["What the dealership sends the finance company", "ما يرسله المعرض إلى شركة التمويل"],
  ManualLetterDealerSendsHint: [
    "The deposit the dealership holds plus its own contribution. Enter 0 when nothing is sent.",
    "العربون الذي يحتفظ به المعرض مضافاً إليه مساهمة المعرض. أدخل 0 إذا لم يُرسل شيء.",
  ],
  ManualLetterSalePriceLabel: ["Sale price", "سعر البيع"],
  ManualLetterAboveSalePriceLabel: [
    "Approved above the sale price (the dealership keeps it)",
    "موافقة أعلى من سعر البيع (يحتفظ بها المعرض)",
  ],
  ManualLetterAboveSalePriceNote: [
    "The difference is recognised as sale revenue of this deal. The sale price stored on the application still shows the quote's price.",
    "يُسجَّل الفرق إيراداً من بيع هذه الصفقة. سعر البيع المحفوظ في الطلب يبقى سعر عرض السعر.",
  ],
  ManualLetterNotEntered: ["Not entered yet", "لم يُدخل بعد"],
  ManualLetterHidden: ["Entered. The figures are not shown to your role.", "تم الإدخال. الأرقام غير ظاهرة لدورك."],
  EnterApprovalLetterAction: ["Enter approval letter", "إدخال كتاب الموافقة"],
  CorrectApprovalLetterAction: ["Correct approval letter", "تصحيح كتاب الموافقة"],
  CorrectDealerSendsAction: ["Correct what the dealership sends", "تصحيح ما يرسله المعرض"],
  ManualLetterNotOwnDeal: [
    "You are this deal's salesperson, so another user who can approve finance applications enters its approval letter.",
    "أنت مندوب المبيعات في هذه الصفقة، لذلك يُدخل كتاب الموافقة مستخدم آخر يملك صلاحية اعتماد طلبات التمويل.",
  ],
  ManualLetterNeedsApprover: [
    "A user who can approve finance applications enters the approval letter.",
    "يُدخل كتاب الموافقة مستخدم يملك صلاحية اعتماد طلبات التمويل.",
  ],
  ManualLetterNeedsApprovedApplication: [
    "The approval letter is entered after the application is approved.",
    "يُدخل كتاب الموافقة بعد اعتماد الطلب.",
  ],
  ManualLetterSealedByHandover: [
    "The vehicle was handed over without an approval letter, so the letter can no longer be entered here.",
    "سُلّمت المركبة دون كتاب موافقة، لذلك لم يعد ممكناً إدخال الكتاب من هنا.",
  ],
  ManualLetterCurrencyUnreadable: [
    "This deal's currency could not be read, so the letter's amounts cannot be entered or shown. Ask an accountant to check the deal.",
    "تعذّرت قراءة عملة هذه الصفقة، لذلك لا يمكن إدخال مبالغ الكتاب أو عرضها. اطلب من المحاسب مراجعة الصفقة.",
  ],
  ManualLetterDealerSendsOnly: [
    "The vehicle has been handed over, so the approved amount and the name are fixed. Only what the dealership sends can be corrected.",
    "سُلّمت المركبة، لذلك أصبح المبلغ الموافق عليه والاسم ثابتين. يمكن تصحيح ما يرسله المعرض فقط.",
  ],
  ManualLetterDialogDesc: [
    "Type the figures exactly as they appear on the finance company's approval letter.",
    "اكتب الأرقام تماماً كما تظهر في كتاب موافقة شركة التمويل.",
  ],
  ManualLetterSuggestionsLabel: ["Names already used", "أسماء مستخدمة سابقاً"],
  ManualLetterSuggestionsLoading: ["Loading names already used…", "جارٍ تحميل الأسماء المستخدمة…"],
  ManualLetterSuggestionsEmpty: ["No name has been used yet.", "لم يُستخدم أي اسم بعد."],
  ManualLetterSuggestionsUnavailable: [
    "The names already used could not be loaded. Type the name.",
    "تعذّر تحميل الأسماء المستخدمة. اكتب الاسم.",
  ],
  ManualLetterNameRequired: ["Enter the finance company's name.", "أدخل اسم شركة التمويل."],
  ManualLetterDealerSendsInvalid: ["Enter 0 or a larger amount.", "أدخل 0 أو مبلغاً أكبر."],
  ManualLetterRecorded: ["Approval letter entered", "تم إدخال كتاب الموافقة"],
  ManualLetterChanged: [
    "The approval letter on this deal changed, so the form was closed. Check the current letter.",
    "تغيّر كتاب الموافقة في هذه الصفقة، لذلك أُغلق النموذج. راجع الكتاب الحالي.",
  ],
  ChecklistApprovalLetterEntered: ["The approval letter is entered", "تم إدخال كتاب الموافقة"],
});
