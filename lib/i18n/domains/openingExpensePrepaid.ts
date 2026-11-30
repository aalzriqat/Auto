import { defineBilingualMessages } from "../defineBilingualMessages";

/**
 * SCRUM-1054: moving an item inside the posted opening entry's expense debit to prepaid expenses. The refusal texts for
 * the `ServerError_EXP_PREPAID_*` codes live in openingExpensePrepaidErrors.ts; these are the screen's own words.
 */
const messages = defineBilingualMessages({
  ExpPrepaidTitle: ["Move an opening expense to prepaid", "نقل مصروف افتتاحي إلى المصروفات المدفوعة مقدماً"],
  ExpPrepaidHelp: [
    "Use this when the opening entry's expense includes something paid in advance for several months, such as a contract or a supply. It is moved to Prepaid Expenses and recognised back into the expense month by month, from the opening month on. Each item is its own request, and a second person approves it.",
    "استخدم هذا الإجراء عندما يتضمن مصروف قيد الافتتاح مبلغاً دُفع مقدماً عن عدة أشهر، مثل عقد أو توريد. يُنقل المبلغ إلى المصروفات المدفوعة مقدماً ويُعاد الاعتراف به في المصروف شهراً بشهر بدءاً من شهر الافتتاح. كل بند طلب مستقل، ويعتمده شخص ثانٍ.",
  ],
  ExpPrepaidLoading: ["Loading the opening expense corrections…", "جارٍ تحميل تصحيحات المصروفات الافتتاحية…"],
  ExpPrepaidUnavailable: ["Opening expense corrections are unavailable right now.", "تصحيحات المصروفات الافتتاحية غير متاحة حالياً."],
  ExpPrepaidNoOpening: ["There is no posted opening entry yet. Post the opening entry first.", "لا يوجد قيد افتتاح مرحّل بعد. رحّل قيد الافتتاح أولاً."],
  ExpPrepaidNone: ["No opening expense has been moved to prepaid.", "لم يُنقل أي مصروف افتتاحي إلى المصروفات المدفوعة مقدماً."],
  ExpPrepaidRequestAction: ["Move an item to prepaid", "نقل بند إلى المدفوعة مقدماً"],
  ExpPrepaidReview: ["Review request", "مراجعة الطلب"],
  ExpPrepaidOneAtATime: ["One request at a time: a new item can be requested after this one is approved or dismissed.", "طلب واحد في كل مرة: يمكن طلب بند جديد بعد اعتماد هذا الطلب أو إلغائه."],
  ExpPrepaidManageNeeded: ["Finance management permission is needed to request or decide.", "تلزم صلاحية إدارة المالية لتقديم طلب أو اتخاذ قرار."],
  ExpPrepaidApprovedTitle: ["Moved to prepaid", "ما نُقل إلى المدفوعة مقدماً"],
  ExpPrepaidScheduleNote: [
    "Each moved item also appears in Prepaid expenses. The monthly amount is recognised when the monthly amortisation runs.",
    "يظهر كل بند منقول أيضاً في المصروفات المدفوعة مقدماً. يُعترف بالمبلغ الشهري عند تشغيل الإطفاء الشهري.",
  ],
  ExpPrepaidShowSchedule: ["Show monthly schedule", "عرض الجدول الشهري"],
  ExpPrepaidJournal: ["Journal entry", "قيد اليومية"],
  ExpPrepaidStatus_PENDING: ["Waiting for approval", "بانتظار الاعتماد"],
  ExpPrepaidStatus_APPROVED: ["Approved", "معتمد"],

  ExpPrepaidItemTitle: ["Item", "البند"],
  ExpPrepaidAmount: ["Amount", "المبلغ"],
  ExpPrepaidExpenseAccount: ["Expense account in the opening entry", "حساب المصروف في قيد الافتتاح"],
  ExpPrepaidExpenseAccountHint: ["The account the opening entry debited for this item. It is credited now and receives the monthly amounts.", "الحساب الذي حمّله قيد الافتتاح بهذا البند. يُقيَّد دائناً الآن وتُحمَّل عليه المبالغ الشهرية."],
  ExpPrepaidTerm: ["Term", "المدة"],
  // One per Intl.PluralRules category (CLDR): Arabic uses all six, English only "one" and "other".
  ExpPrepaidTermValue_zero: ["{n} months", "{n} شهر"],
  ExpPrepaidTermValue_one: ["{n} month", "شهر واحد"],
  ExpPrepaidTermValue_two: ["{n} months", "شهران"],
  ExpPrepaidTermValue_few: ["{n} months", "{n} أشهر"],
  ExpPrepaidTermValue_many: ["{n} months", "{n} شهرًا"],
  ExpPrepaidTermValue_other: ["{n} months", "{n} شهر"],
  ExpPrepaidStartMonth: ["First month", "الشهر الأول"],
  ExpPrepaidRequestedBy: ["Requested by", "مقدّم الطلب"],
  ExpPrepaidByYou: ["You", "أنت"],
  ExpPrepaidByOther: ["Another team member", "عضو آخر في الفريق"],
  ExpPrepaidWaitingSecondPerson: ["You asked for this. A different authorised person must approve it; you can dismiss it.", "أنت من قدّم هذا الطلب. يجب أن يعتمده شخص مخوّل آخر، ويمكنك إلغاؤه."],

  ExpPrepaidRequestTitle: ["Move an opening expense to prepaid", "نقل مصروف افتتاحي إلى المدفوعة مقدماً"],
  ExpPrepaidRequestHelp: [
    "One item per request. Enter what the opening entry's expense includes for this item and how many months it covers. The first month is the opening month.",
    "بند واحد لكل طلب. أدخل ما يتضمنه مصروف قيد الافتتاح لهذا البند وعدد الأشهر التي يغطيها. الشهر الأول هو شهر الافتتاح.",
  ],
  ExpPrepaidAmountInput: ["Amount ({currency})", "المبلغ ({currency})"],
  ExpPrepaidTermInput: ["Term in months (1 to {max})", "المدة بالأشهر (من 1 إلى {max})"],
  ExpPrepaidTitleRequired: ["Enter a name for the item.", "أدخل اسماً للبند."],
  ExpPrepaidFiguresRequired: ["Enter a positive amount and a whole number of months from 1 to {max}.", "أدخل مبلغاً موجباً وعدداً صحيحاً من الأشهر من 1 إلى {max}."],
  ExpPrepaidPreviewTitle: ["What this request would post", "ما سيرحّله هذا الطلب"],
  ExpPrepaidPreviewEmpty: ["Enter the amount and the term to see the journal and the monthly amounts.", "أدخل المبلغ والمدة لعرض القيد والمبالغ الشهرية."],
  ExpPrepaidPreviewLoading: ["Calculating…", "جارٍ الحساب…"],
  ExpPrepaidPreviewMismatch: ["The preview does not match these figures. Check them and try again.", "المعاينة لا تطابق هذه الأرقام. راجعها وحاول مجدداً."],
  ExpPrepaidOpeningDebit: ["Opening entry's debit to this account", "ما حمّله قيد الافتتاح على هذا الحساب"],
  ExpPrepaidAlreadyMoved: ["Already moved to prepaid", "ما نُقل سابقاً إلى المدفوعة مقدماً"],
  ExpPrepaidRemaining: ["Available to move before this request", "المتاح للنقل قبل هذا الطلب"],
  ExpPrepaidPrepaidAccount: ["Prepaid expenses", "مصروفات مدفوعة مقدماً"],
  ExpPrepaidAccountWithCode: ["{name} ({code})", "{name} ({code})"],
  ExpPrepaidJournalAccount: ["Account", "الحساب"],
  ExpPrepaidJournalDebit: ["Debit", "مدين"],
  ExpPrepaidJournalCredit: ["Credit", "دائن"],
  ExpPrepaidJournalCaption: ["Journal entry", "قيد اليومية"],
  ExpPrepaidJournalDated: ["Dated at the opening date, {date}.", "بتاريخ الافتتاح، {date}."],
  ExpPrepaidMonth: ["Month", "الشهر"],
  ExpPrepaidMonthlyAmount: ["Recognised in the expense", "المعترف به في المصروف"],
  ExpPrepaidMonthlyCaption: ["Monthly amounts", "المبالغ الشهرية"],
  ExpPrepaidStartFixed: ["The first month is the opening month and cannot be changed.", "الشهر الأول هو شهر الافتتاح ولا يمكن تغييره."],
  ExpPrepaidNoCash: ["Cash and bank balances do not change.", "لا تتغير أرصدة النقد والبنوك."],
  ExpPrepaidSubmit: ["Send for approval", "إرسال للاعتماد"],
  ExpPrepaidRequested: ["Request sent. A second person must approve it.", "أُرسل الطلب. يجب أن يعتمده شخص ثانٍ."],

  ExpPrepaidReviewTitle: ["Review: move an opening expense to prepaid", "مراجعة: نقل مصروف افتتاحي إلى المدفوعة مقدماً"],
  ExpPrepaidApprovalPosts: ["What approval posts", "ما سيرحّله الاعتماد"],
  ExpPrepaidCannotApprove: ["It cannot be approved now; it can be dismissed.", "لا يمكن اعتماده الآن، ويمكن إلغاؤه."],
  ExpPrepaidNoUndo: [
    "There is no undo. Once approved, this journal entry and its monthly schedule cannot be reversed from the system in this release. Check every figure before approving.",
    "لا يوجد تراجع. بعد الاعتماد لا يمكن عكس هذا القيد وجدوله الشهري من النظام في هذا الإصدار. راجع كل رقم قبل الاعتماد.",
  ],
  ExpPrepaidApprove: ["Approve and post", "اعتماد وترحيل"],
  ExpPrepaidDismiss: ["Dismiss request", "إلغاء الطلب"],
  ExpPrepaidApproved: ["Approved and posted.", "اعتُمد ورُحّل."],
  ExpPrepaidRequestChanged: [
    "The request you were reviewing has changed. Read the current request before deciding.",
    "تغيّر الطلب الذي كنت تراجعه. اقرأ الطلب الحالي قبل اتخاذ القرار.",
  ],
  ExpPrepaidDismissed: ["Request dismissed. Nothing was posted.", "أُلغي الطلب. لم يُرحَّل أي شيء."],
});

export const openingExpensePrepaidEn = messages.en;
export const openingExpensePrepaidAr = messages.ar;
