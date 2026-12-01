import { defineBilingualMessages } from "../defineBilingualMessages";

/**
 * SCRUM-1045 - Cash receipts and payments report (components/accounting/reports/CashReceiptsPaymentsReport.tsx).
 *
 * `CashFlowReason_<reason>` and `CashFlowFamily_<family>` are looked up through typed maps in that component, so the
 * literal-key scan in keyCoverage.test.ts cannot see them; the component's test enumerates both maps and fails if
 * either locale lacks a key. Source families shared with the journal screen use `JournalSource_<family>`.
 */
const messages = defineBilingualMessages({
  CashFlowReport: ["Cash receipts and payments", "المقبوضات والمدفوعات النقدية"],
  CashFlowBasis: [
    "Money in and out of the cash account and each bank account, from posted ledger entries only. Days are UTC days.",
    "الأموال الداخلة إلى حساب النقد وكل حساب بنكي والخارجة منها، من القيود المرحّلة في دفتر الأستاذ فقط. الأيام محسوبة بتوقيت UTC.",
  ],
  CashFlowPeriod: ["{from} to {to}, {currency}", "من {from} إلى {to}، {currency}"],
  CashFlowAccessRequired: [
    "This report needs finance access and cost-price access, like the other financial statements. Ask an administrator to update your role.",
    "يحتاج هذا التقرير إلى صلاحية المالية وصلاحية عرض سعر التكلفة، مثل باقي القوائم المالية. اطلب من المسؤول تحديث دورك.",
  ],
  CashFlowCurrencyUnknown: [
    "This report needs the organization's currency, which could not be read: it is not set, or your role cannot view the settings. Ask an administrator.",
    "يحتاج هذا التقرير إلى عملة المؤسسة، وتعذّرت قراءتها: إما أنها غير محددة أو أن دورك لا يتيح عرض الإعدادات. راجع المسؤول.",
  ],
  CashFlowCurrencyUnsupported: [
    "This report cannot be shown in the organization's currency ({currency}).",
    "لا يمكن عرض هذا التقرير بعملة المؤسسة ({currency}).",
  ],
  CashFlowOpening: ["Opening balance", "الرصيد الافتتاحي"],
  CashFlowClosing: ["Closing balance", "الرصيد الختامي"],
  CashFlowReceipts: ["Receipts", "المقبوضات"],
  CashFlowPayments: ["Payments", "المدفوعات"],
  CashFlowTotalReceipts: ["Total receipts", "إجمالي المقبوضات"],
  CashFlowTotalPayments: ["Total payments", "إجمالي المدفوعات"],
  CashFlowSourceColumn: ["Source", "المصدر"],
  CashFlowAmountColumn: ["Amount", "المبلغ"],
  CashFlowNoneInSection: ["None in this period", "لا يوجد في هذه الفترة"],
  CashFlowRestricted: ["Total only: your role cannot see these lines", "الإجمالي فقط: دورك لا يتيح عرض هذه البنود"],
  CashFlowNoMovement: [
    "No money came in or went out of this account in this period.",
    "لم تدخل أي أموال إلى هذا الحساب ولم تخرج منه في هذه الفترة.",
  ],
  CashFlowNoAccounts: ["There is no cash or bank account in this currency.", "لا يوجد حساب نقد أو حساب بنكي بهذه العملة."],
  CashFlowCashAccount: ["Cash on hand", "النقد في الصندوق"],
  CashFlowAllBanks: ["Bank accounts", "الحسابات البنكية"],
  CashFlowKindCash: ["Cash", "نقد"],
  CashFlowKindBank: ["Bank", "بنك"],
  CashFlowInactive: ["Inactive", "غير نشط"],
  CashFlowDeleted: ["Deleted", "محذوف"],
  CashFlowCombined: ["All cash and bank accounts", "جميع حسابات النقد والبنوك"],
  CashFlowCombinedNote: [
    "Transfers between your own accounts are left out of receipts and payments here and shown on their own rows.",
    "التحويلات بين حساباتك مستثناة هنا من المقبوضات والمدفوعات وتظهر في صفوف خاصة بها.",
  ],
  CashFlowTransfersIn: ["Transfers in between own accounts", "تحويلات واردة بين الحسابات الخاصة"],
  CashFlowTransfersOut: ["Transfers out between own accounts", "تحويلات صادرة بين الحسابات الخاصة"],
  CashFlowTransfersNet: ["Net transfers between own accounts", "صافي التحويلات بين الحسابات الخاصة"],
  CashFlowWithheldReport: ["This report is withheld. {reason}", "هذا التقرير محجوب. {reason}"],
  CashFlowWithheldAccount: ["The figures of this account are withheld. {reason}", "أرقام هذا الحساب محجوبة. {reason}"],
  CashFlowWithheldCombined: ["The combined figures are withheld. {reason}", "الأرقام المجمّعة محجوبة. {reason}"],
  CashFlowReason_OVER_LIMIT: [
    "There are too many entries in this period to check. Choose a shorter period.",
    "عدد القيود في هذه الفترة أكبر من أن يُتحقق منه. اختر فترة أقصر.",
  ],
  CashFlowReason_PROOF_TOO_LARGE: [
    "The opening or closing balance could not be proven within this report's limits.",
    "تعذّر إثبات الرصيد الافتتاحي أو الختامي ضمن حدود هذا التقرير.",
  ],
  CashFlowReason_UNATTRIBUTED_GL_ACTIVITY: [
    "Some bank entries are not linked to one of the listed bank accounts.",
    "بعض القيود البنكية غير مرتبطة بأي من الحسابات البنكية المدرجة.",
  ],
  CashFlowReason_BALANCE_HISTORY_INCOMPLETE: [
    "The balance history of this account could not be verified.",
    "تعذّر التحقق من سجل أرصدة هذا الحساب.",
  ],
  CashFlowReason_CASH_ACCOUNT_AMBIGUOUS: [
    "The cash account in the chart of accounts is not unique.",
    "حساب النقد في دليل الحسابات غير فريد.",
  ],
  CashFlowReason_BANK_ACCOUNT_AMBIGUOUS: [
    "The bank account in the chart of accounts is not unique.",
    "حساب البنك في دليل الحسابات غير فريد.",
  ],
  CashFlowReason_NOT_RECONCILED: [
    "The figures do not reconcile with the ledger balances, so they are not shown.",
    "الأرقام لا تتطابق مع أرصدة دفتر الأستاذ، لذلك لا تُعرض.",
  ],
  CashFlowReason_ACCOUNT_WITHHELD: [
    "One or more of the accounts above is withheld.",
    "حساب واحد أو أكثر من الحسابات أعلاه محجوب.",
  ],
  CashFlowReason_RESET_IN_PROGRESS: [
    "A financial reset is in progress. Try again when it has finished.",
    "إعادة تعيين مالية قيد التنفيذ. حاول مرة أخرى بعد انتهائها.",
  ],
  CashFlowReason_UNAVAILABLE: [
    "The report could not be produced right now. Try again later.",
    "تعذّر إعداد التقرير الآن. حاول مرة أخرى لاحقاً.",
  ],
  CashFlowReasonUnknown: ["No reason was given.", "لم يُذكر سبب."],
  CashFlowUnattributedDetail: [
    "{count} bank line(s) not linked to a listed bank account; the earliest is dated {date}.",
    "{count} بند بنكي غير مرتبط بحساب بنكي مدرج؛ أقدمها بتاريخ {date}.",
  ],
  CashFlowUnattributedBeforePeriod: [
    "{count} bank line(s) not linked to a listed bank account, all dated before this period.",
    "{count} بند بنكي غير مرتبط بحساب بنكي مدرج، وجميعها مؤرخة قبل هذه الفترة.",
  ],
  CashFlowUnclassifiedNotice: [
    "Some entries could not be classified. They are shown in the Unclassified group; review them in the General Ledger.",
    "تعذّر تصنيف بعض القيود. تظهر ضمن مجموعة غير مصنّف؛ راجعها في دفتر الأستاذ العام.",
  ],
  CashFlowNotYetPosted: [
    "{count} posting(s) dated in this period are not yet in the ledger, so these figures may be behind.",
    "{count} قيد مؤرخ في هذه الفترة لم يُرحّل بعد إلى دفتر الأستاذ، لذلك قد تكون هذه الأرقام متأخرة.",
  ],
  CashFlowNotYetPostedAtLeast: [
    "At least {count} posting(s) dated in this period are not yet in the ledger, so these figures may be behind.",
    "ما لا يقل عن {count} قيد مؤرخ في هذه الفترة لم يُرحّل بعد إلى دفتر الأستاذ، لذلك قد تكون هذه الأرقام متأخرة.",
  ],
  CashFlowFamily_OWN_TRANSFER: ["Transfers between own accounts", "تحويلات بين الحسابات الخاصة"],
  CashFlowFamily_UNCLASSIFIED: ["Unclassified", "غير مصنّف"],
  // Its own label: under the "Opening balance" row, the journal's "Opening balance" would read as the same figure.
  CashFlowFamily_OPENING_BALANCE: ["Opening balance entries", "قيود الرصيد الافتتاحي"],
  CashFlowFamilyUnknown: ["Unrecognised source ({family})", "مصدر غير معروف ({family})"],
  CashFlowShowLines: ["Show lines ({count})", "عرض البنود ({count})"],
  CashFlowDate: ["Date", "التاريخ"],
  CashFlowDescription: ["Description", "الوصف"],
  CashFlowMoneyIn: ["Money in", "وارد"],
  CashFlowMoneyOut: ["Money out", "صادر"],
  CashFlowReversalTag: ["Reversal", "عكس"],
  CashFlowTransferTag: ["Own transfer", "تحويل داخلي"],
  // Statement view (owner ruling 2026-11-30, comment 26466): components/accounting/reports/CashFlowStatementView.tsx.
  CashFlowSummaryByAccount: ["Summary by account", "ملخص حسب الحساب"],
  CashFlowAccountColumn: ["Account", "الحساب"],
  CashFlowOfWhichTransfersIn: ["Of which transfers in", "منها تحويلات واردة"],
  CashFlowOfWhichTransfersOut: ["Of which transfers out", "منها تحويلات صادرة"],
  CashFlowTotalRow: ["Total", "المجموع"],
  CashFlowSideTotal: ["Total ({count} line(s))", "المجموع ({count} حركة)"],
  CashFlowNotAvailable: ["Not available", "غير متوفر"],
  CashFlowTotalWithheld: ["The total is not shown. {reason}", "المجموع غير معروض. {reason}"],
  CashFlowGrossNote: [
    "Receipts and payments include transfers between your own accounts: each transfer is a payment from one account and a receipt into another.",
    "المقبوضات والمدفوعات تشمل التحويلات بين حساباتك: كل تحويل يظهر دفعةً من حساب وقبضاً في حساب آخر.",
  ],
  // The same wording family as CashFlowRestricted: lines the role cannot see, with their count.
  CashFlowHiddenLines: ["Lines your role cannot see ({count})", "بنود لا يتيح دورك عرضها ({count})"],
  CashFlowListIncomplete: [
    "This list may be incomplete, so its total is not shown.",
    "قد تكون هذه القائمة غير مكتملة، لذلك لا يُعرض مجموعها.",
  ],
  CashFlowDuplicateBankName: ["{name} (no. {number})", "{name} (رقم {number})"],
});

export const cashFlowEn = messages.en;
export const cashFlowAr = messages.ar;
