import { defineBilingualMessages } from "../defineBilingualMessages";

/**
 * SCRUM-997 part C: the screen for recognising the sales and cost of sales of the opening month's days before the system
 * started. The refusal texts for the `ServerError_PRE_SYSTEM_*` codes live in preSystemRecognitionErrors.ts; these are
 * the screen's own words.
 */
const messages = defineBilingualMessages({
  PreSystemTitle: ["Result before the system started", "النتيجة قبل بدء النظام"],
  PreSystemHelp: [
    "When the opening entry is dated after the first day of its month, the profit of the earlier days sits inside the opening entry's retained earnings. Recognise those days' result here, as a net result or as sales and cost of sales, so the opening month's profit and loss shows it. Nothing is posted until a second authorised person approves.",
    "عندما يكون قيد الافتتاح مؤرخاً بعد أول يوم من شهره، تكون أرباح الأيام السابقة ضمن الأرباح المحتجزة في قيد الافتتاح. اعترف هنا بنتيجة تلك الأيام، كصافي نتيجة أو كمبيعات وتكلفة مبيعات، لتظهر في قائمة الدخل لشهر الافتتاح. لا يُرحَّل شيء حتى يعتمده شخص مخوّل آخر.",
  ],
  PreSystemReportsNote: [
    "Operational sales and profit reports and the dashboard will not show this recognition. It appears in the general ledger and the income statement only.",
    "لن تظهر هذه المبالغ في تقارير المبيعات والأرباح التشغيلية ولا في لوحة المعلومات. تظهر في دفتر الأستاذ العام وقائمة الدخل فقط.",
  ],
  PreSystemLoading: ["Checking sales before the system started…", "جارٍ التحقق من مبيعات ما قبل بدء النظام…"],
  PreSystemUnavailable: [
    "Sales before the system started are unavailable right now.",
    "مبيعات ما قبل بدء النظام غير متاحة حالياً.",
  ],
  PreSystemNoRequest: ["No recognition has been requested.", "لم يُطلب أي اعتراف بعد."],
  PreSystemManageNeeded: [
    "Finance management permission is needed to request or approve a recognition.",
    "تلزم صلاحية إدارة المالية لطلب الاعتراف أو اعتماده.",
  ],
  PreSystemStatus_PENDING: ["Waiting for approval", "بانتظار الاعتماد"],
  PreSystemStatus_APPROVED: ["Posted", "مُرحَّل"],
  PreSystemStatus_UNDO_PENDING: ["Undo waiting for approval", "التراجع بانتظار الاعتماد"],
  PreSystemStatus_UNDONE: ["Undone", "تم التراجع"],
  PreSystemStatus_DISMISSED: ["Dismissed", "مُلغى"],
  PreSystemSales: ["Sales", "المبيعات"],
  PreSystemCost: ["Cost of sales", "تكلفة المبيعات"],
  PreSystemMargin: ["Margin", "هامش الربح"],
  PreSystemNetResult: ["Net result", "صافي النتيجة"],
  PreSystemEntryMode: ["What do you have for those days?", "ما الذي لديك عن تلك الأيام؟"],
  PreSystemModeNet: ["I have only the net result", "لدي صافي النتيجة فقط"],
  PreSystemModeGross: ["I have sales and cost", "لدي المبيعات والتكلفة"],
  PreSystemNetInput: ["Net result ({currency})", "صافي النتيجة ({currency})"],
  PreSystemNetRequired: [
    "Enter the net result as an amount above zero using digits and a decimal point only, with no thousands separators, and no more decimal places than the currency allows.",
    "أدخل صافي النتيجة بمبلغ أكبر من صفر بالأرقام وفاصلة عشرية فقط، دون فواصل الآلاف، ودون تجاوز عدد المنازل العشرية للعملة.",
  ],
  PreSystemNetNoGross: [
    "Only the net result is recorded. The gross sales and cost of those days will not be shown anywhere.",
    "يُسجَّل صافي النتيجة فقط. لن تظهر المبيعات الإجمالية ولا تكلفتها لتلك الأيام في أي مكان.",
  ],
  PreSystemNetCodeClash: [
    "Account code 4191 is already used by another account. Move that account to a different code first. Nothing was sent.",
    "رمز الحساب 4191 مستخدم لحساب آخر. انقل ذلك الحساب إلى رمز آخر أولاً. لم يُرسَل أي شيء.",
  ],
  PreSystemGrossCodeClash: [
    "Account code 4190 or 5190 is already used by another account. Move that account to a different code first. Nothing was sent.",
    "رمز الحساب 4190 أو 5190 مستخدم لحساب آخر. انقل ذلك الحساب إلى رمز آخر أولاً. لم يُرسَل أي شيء.",
  ],
  PreSystemApproveNotReady: [
    "The figures of this request cannot be read, so it cannot be approved here. It can still be dismissed.",
    "تعذّرت قراءة أرقام هذا الطلب، لذا لا يمكن اعتماده من هنا. يمكن إلغاؤه.",
  ],
  PreSystemWindow: ["Days covered", "الأيام المشمولة"],
  PreSystemWindowValue: ["From {start} until before {end}", "من {start} حتى ما قبل {end}"],
  PreSystemReason: ["Reason", "السبب"],
  PreSystemUndoReason: ["Reason for undo", "سبب التراجع"],
  PreSystemRequestedBy: ["Requested by", "مقدّم الطلب"],
  PreSystemUndoRequestedBy: ["Undo requested by", "طالب التراجع"],
  PreSystemByYou: ["You", "أنت"],
  PreSystemByOther: ["Another authorised person", "شخص مخوّل آخر"],
  PreSystemWaitingSecondPerson: [
    "You requested this. It is waiting for a second authorised person to approve it. You can dismiss it.",
    "أنت من قدّم هذا الطلب. ينتظر اعتماد شخص مخوّل آخر. يمكنك إلغاؤه.",
  ],
  PreSystemUndoWaitingSecondPerson: [
    "You requested this undo. It is waiting for a second authorised person to approve it. You can dismiss it.",
    "أنت من طلب هذا التراجع. ينتظر اعتماد شخص مخوّل آخر. يمكنك إلغاؤه.",
  ],
  PreSystemJournal: ["Journal entry", "قيد اليومية"],
  PreSystemUndoJournal: ["Undo journal entry", "قيد التراجع"],
  PreSystemJournalDate: ["Journal date", "تاريخ القيد"],
  PreSystemOpeningDate: ["Opening entry date", "تاريخ قيد الافتتاح"],
  PreSystemOpeningProfit: ["Profit carried in the opening entry", "الأرباح المرحّلة في قيد الافتتاح"],
  PreSystemRecognisedMargin: ["Profit already recognised", "الربح المعترف به سابقاً"],
  PreSystemCeilingRemaining: ["Profit that can still be recognised", "الربح المتبقي القابل للاعتراف"],
  PreSystemRecognisedTitle: ["Recognitions", "الاعترافات"],
  PreSystemRequestAction: ["Request recognition", "طلب الاعتراف"],
  PreSystemRequestTitle: ["Recognise sales before the system started", "الاعتراف بمبيعات ما قبل بدء النظام"],
  PreSystemSalesInput: ["Sales total ({currency})", "إجمالي المبيعات ({currency})"],
  PreSystemCostInput: ["Cost of sales total ({currency})", "إجمالي تكلفة المبيعات ({currency})"],
  PreSystemAmountsRequired: [
    "Enter sales and cost of sales as amounts above zero, with no more decimal places than the currency allows.",
    "أدخل المبيعات وتكلفة المبيعات بمبالغ أكبر من صفر، دون تجاوز عدد المنازل العشرية للعملة.",
  ],
  PreSystemReasonHint: [
    "Explain where these figures come from (up to 500 characters).",
    "اشرح مصدر هذه الأرقام (حتى 500 حرف).",
  ],
  PreSystemUndoReasonHint: [
    "Explain why this recognition must be undone (up to 500 characters).",
    "اشرح سبب ضرورة التراجع عن هذا الاعتراف (حتى 500 حرف).",
  ],
  PreSystemReasonRequired: ["Enter a reason.", "أدخل السبب."],
  PreSystemPreviewTitle: ["Journal that will be posted", "القيد الذي سيُرحَّل"],
  PreSystemPreviewEmpty: [
    "Enter sales higher than cost of sales to see the journal.",
    "أدخل مبيعات أعلى من تكلفة المبيعات لترى القيد.",
  ],
  PreSystemPreviewEmptyNet: ["Enter the net result to see the journal.", "أدخل صافي النتيجة لترى القيد."],
  PreSystemJournalAccount: ["Account", "الحساب"],
  PreSystemJournalDebit: ["Debit", "مدين"],
  PreSystemJournalCredit: ["Credit", "دائن"],
  PreSystemLineRetained: ["{code} Retained earnings (margin)", "{code} الأرباح المحتجزة (هامش الربح)"],
  PreSystemLineRetainedNet: ["{code} Retained earnings (net result)", "{code} الأرباح المحتجزة (صافي النتيجة)"],
  PreSystemLineNetResult: ["{code} Net Result of Deals Before System Start", "{code} صافي نتيجة صفقات ما قبل بدء النظام"],
  PreSystemLineCost: ["{code} Cost of sales before system start", "{code} تكلفة مبيعات ما قبل بدء النظام"],
  PreSystemLineSales: ["{code} Sales before system start", "{code} مبيعات ما قبل بدء النظام"],
  PreSystemJournalDated: ["Dated {date}, the opening entry date.", "بتاريخ {date}، وهو تاريخ قيد الافتتاح."],
  PreSystemNoCash: [
    "Cash, bank and total equity do not change. Nothing is posted until a second authorised person approves.",
    "لا تتغير أرصدة النقد والبنوك ولا إجمالي حقوق الملكية. لا يُرحَّل شيء حتى يعتمده شخص مخوّل آخر.",
  ],
  PreSystemSubmit: ["Request approval", "طلب الاعتماد"],
  PreSystemRequested: [
    "Request sent. A second authorised person must approve it.",
    "أُرسل الطلب. يجب أن يعتمده شخص مخوّل آخر.",
  ],
  PreSystemReview: ["Review request", "مراجعة الطلب"],
  PreSystemReviewTitle: ["Review the recognition request", "مراجعة طلب الاعتراف"],
  PreSystemApproveNote: [
    "Approving posts exactly the figures shown. If they have changed, nothing is posted.",
    "يرحّل الاعتماد الأرقام المعروضة نفسها. إذا تغيّرت فلن يُرحَّل شيء.",
  ],
  PreSystemApprove: ["Approve and post", "اعتماد وترحيل"],
  PreSystemDismiss: ["Dismiss request", "إلغاء الطلب"],
  PreSystemApproved: ["Posted. The opening month's income statement now shows it.", "تم الترحيل. يظهر الآن في قائمة الدخل لشهر الافتتاح."],
  PreSystemDismissed: ["Request dismissed.", "أُلغي الطلب."],
  PreSystemUndoAction: ["Request undo", "طلب التراجع"],
  PreSystemUndoTitle: ["Undo this recognition", "التراجع عن هذا الاعتراف"],
  PreSystemUndoHelp: [
    "The whole recognition is reversed by a mirror journal at the same date. A second authorised person must approve.",
    "يُعكس الاعتراف بالكامل بقيد مقابل بالتاريخ نفسه. يجب أن يعتمده شخص مخوّل آخر.",
  ],
  PreSystemUndoRequested: [
    "Undo requested. A second authorised person must approve it.",
    "طُلب التراجع. يجب أن يعتمده شخص مخوّل آخر.",
  ],
  PreSystemReviewUndo: ["Review undo", "مراجعة التراجع"],
  PreSystemUndoReviewTitle: ["Review the undo request", "مراجعة طلب التراجع"],
  PreSystemUndoApprove: ["Approve undo", "اعتماد التراجع"],
  PreSystemUndoDismiss: ["Dismiss undo", "إلغاء التراجع"],
  PreSystemUndone: ["The recognition was undone.", "تم التراجع عن الاعتراف."],
  PreSystemUndoDismissed: ["Undo request dismissed.", "أُلغي طلب التراجع."],
});

export const preSystemRecognitionEn = messages.en;
export const preSystemRecognitionAr = messages.ar;
