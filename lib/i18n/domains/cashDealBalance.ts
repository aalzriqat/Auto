import { defineBilingualMessages } from "../defineBilingualMessages";

/**
 * SCRUM-968 PR 3: screen copy for the cash deal with a part deposit (balance approval, sale-invoice receipt void, commissions
 * held until the sale is paid). Server refusals stay in `cashBalanceApprovalErrors.ts`; this file holds only what the screens say.
 */
const messages = defineBilingualMessages({
  CashBalanceTitle: ["Unpaid balance approval", "الموافقة على الرصيد غير المدفوع"],
  CashBalanceDesc: [
    "The customer paid part of the price as a deposit. The car can be handed over and the deal closed with the rest unpaid only under an approved balance.",
    "دفع العميل جزءًا من السعر كعربون. لا يمكن تسليم المركبة وإغلاق الصفقة مع بقاء باقي المبلغ غير مدفوع إلا بموافقة على الرصيد.",
  ],
  CashBalanceLoading: ["Loading the balance approval…", "جارٍ تحميل موافقة الرصيد…"],
  CashBalanceInvoice: ["Invoice", "الفاتورة"],
  CashBalanceDepositsApplied: ["Deposits applied", "العربون المطبّق"],
  CashBalanceBalance: ["Unpaid balance", "الرصيد غير المدفوع"],
  CashBalancePromisedDate: ["Promised payment date", "تاريخ الدفع الموعود"],
  CashBalancePromisedDateMissing: [
    "No promised payment date yet. Register the date the customer promised to pay the balance before requesting an approval.",
    "لم يُسجَّل تاريخ دفع موعود بعد. سجّل التاريخ الذي وعد العميل بدفع الرصيد فيه قبل طلب الموافقة.",
  ],
  CashBalanceRegisterPromisedDate: ["Register promised date", "تسجيل التاريخ الموعود"],
  CashBalanceTermsUnavailable: [
    "The balance of this deal cannot be shown right now. Closing still checks it on the server.",
    "لا يمكن عرض رصيد هذه الصفقة الآن. يتحقق النظام منه عند الإغلاق.",
  ],
  CashBalanceNoBalance: ["The deposits cover the whole invoice. No approval is needed.", "العربون يغطي الفاتورة كاملة. لا حاجة إلى موافقة."],
  CashBalanceNoRequest: ["No balance approval has been requested yet.", "لم يُطلب أي موافقة على الرصيد بعد."],
  CashBalanceStatus_PENDING: ["Waiting for approval", "بانتظار الموافقة"],
  CashBalanceStatus_APPROVED: ["Approved", "تمت الموافقة"],
  CashBalanceStatus_REJECTED: ["Rejected", "مرفوض"],
  CashBalanceStatus_CANCELLED: ["Cancelled", "ملغى"],
  CashBalanceStatus_SUPERSEDED: ["Replaced by a newer request", "استُبدل بطلب أحدث"],
  CashBalanceStatus_CONSUMED: ["Used to close the sale", "استُخدمت لإغلاق البيع"],
  CashBalanceValidity_TERMS_CHANGED: [
    "The deal's amounts changed after this request, so it no longer covers the deal. Request a new approval.",
    "تغيّرت مبالغ الصفقة بعد هذا الطلب، لذا لم يعد يغطي الصفقة. اطلب موافقة جديدة.",
  ],
  CashBalanceValidity_DATE_CHANGED: [
    "The promised date changed after this request, so it no longer covers the deal. Request a new approval.",
    "تغيّر التاريخ الموعود بعد هذا الطلب، لذا لم يعد يغطي الصفقة. اطلب موافقة جديدة.",
  ],
  CashBalanceValidity_PROMISE_EXPIRED: [
    "The promised date passed before the handover, so this approval no longer covers the deal. Register a new date and request a new approval.",
    "مضى التاريخ الموعود قبل التسليم، لذا لم تعد هذه الموافقة تغطي الصفقة. سجّل تاريخًا جديدًا واطلب موافقة جديدة.",
  ],
  CashBalanceValidity_NOT_CASH: [
    "This deal is no longer a cash deal, so the balance approval does not apply to it.",
    "لم تعد هذه الصفقة نقدية، لذا لا تنطبق عليها موافقة الرصيد.",
  ],
  CashBalanceCovered: [
    "This approval covers the balance. The car can be handed over and the deal closed with this amount owed by the customer.",
    "هذه الموافقة تغطي الرصيد. يمكن تسليم المركبة وإغلاق الصفقة مع بقاء هذا المبلغ مستحقًا على العميل.",
  ],
  CashBalanceApprovedPaused: [
    "Balance approvals are switched off, so this approval is paused. The car cannot be handed over and the deal cannot close with this balance unpaid until approvals are switched back on.",
    "الموافقة على الأرصدة متوقفة، لذا هذه الموافقة معلّقة. لا يمكن تسليم المركبة ولا إغلاق الصفقة مع بقاء هذا الرصيد غير مدفوع حتى يُعاد تشغيل الموافقات.",
  ],
  CashBalanceRequestReason: ["Reason for the request", "سبب الطلب"],
  CashBalanceRequestSubmit: ["Request balance approval", "طلب الموافقة على الرصيد"],
  CashBalanceRequestNew: ["Request a new approval", "طلب موافقة جديدة"],
  CashBalanceRequested: ["Balance approval requested.", "تم طلب الموافقة على الرصيد."],
  CashBalanceCancel: ["Cancel request", "إلغاء الطلب"],
  CashBalanceCancelReason: ["Reason for cancelling", "سبب الإلغاء"],
  CashBalanceCancelConfirm: ["Confirm cancellation", "تأكيد الإلغاء"],
  CashBalanceCancelled: ["Balance approval request cancelled.", "تم إلغاء طلب الموافقة على الرصيد."],
  CashBalanceLockedAfterHandover: [
    "The vehicle has been handed over, so this approval can no longer be cancelled or replaced.",
    "تم تسليم المركبة، لذا لم يعد بالإمكان إلغاء هذه الموافقة أو استبدالها.",
  ],
  CashBalanceUnavailable: [
    "Approving an unpaid balance on a cash deal is not available yet, so a cash car can be handed over only once deposits cover the full price.",
    "الموافقة على رصيد غير مدفوع في صفقة نقدية غير متاحة بعد، لذا لا يمكن تسليم مركبة نقدية إلا بعد أن يغطي العربون السعر كاملًا.",
  ],
  CashBalanceReasonRequired: ["Enter a reason of at most 500 characters.", "أدخل سببًا لا يزيد عن 500 حرف."],
  CashBalanceActionFailed: ["The balance approval could not be saved. Try again.", "تعذّر حفظ موافقة الرصيد. حاول مرة أخرى."],
  CashBalanceRequestedBy: ["Requested by", "طلبها"],
  CashBalanceDecidedBy: ["Decided by", "قرّرها"],
  CashBalanceRequestReasonShown: ["Reason", "السبب"],
  CashBalanceDecisionNotes: ["Decision notes", "ملاحظات القرار"],
  CashBalanceOwnerSelfApproved: ["Approved by the owner on his own deal", "وافق عليها المالك على صفقته بنفسه"],
  CashBalanceApprove: ["Approve balance", "الموافقة على الرصيد"],
  CashBalanceReject: ["Reject", "رفض"],
  CashBalanceDecisionReason: ["Reason", "السبب"],
  CashBalanceRejectNeedsReason: ["Give a reason for rejecting.", "اذكر سبب الرفض."],
  CashBalanceOwnerSelfNotice: [
    "You are the owner approving your own deal. This approval will be recorded as an owner self-approval.",
    "أنت المالك وتوافق على صفقتك بنفسك. ستُسجَّل هذه الموافقة على أنها موافقة ذاتية من المالك.",
  ],
  CashBalanceOwnRequest: [
    "You requested this balance or you are the deal's salesperson, so another approver must decide it.",
    "أنت من طلب هذا الرصيد أو أنت مندوب المبيعات في الصفقة، لذا يجب أن يقرره موافق آخر.",
  ],
  CashBalanceSessionRefused: [
    "A support or impersonation session cannot decide this request. Sign in as yourself to decide it.",
    "لا يمكن البت في هذا الطلب من جلسة دعم أو انتحال. سجّل الدخول بحسابك للبت فيه.",
  ],
  CashBalanceDecisionUnavailable: [
    "This request can't be decided from this screen. Refresh the page and try again.",
    "لا يمكن البت في هذا الطلب من هذه الشاشة. حدّث الصفحة وحاول مرة أخرى.",
  ],
  CashBalanceApprovePaused: [
    "Approving an unpaid balance is not available yet. You can still reject the request.",
    "الموافقة على رصيد غير مدفوع غير متاحة بعد. لا يزال بإمكانك رفض الطلب.",
  ],
  CashBalanceRetrySameDetails: [
    "The response may have been lost. Retry with the same reason until its outcome is confirmed.",
    "قد تكون الاستجابة قد فُقدت. أعد المحاولة بالسبب نفسه حتى تتأكد من النتيجة.",
  ],
  CashBalanceApproved: ["Balance approved.", "تمت الموافقة على الرصيد."],
  CashBalanceRejected: ["Balance request rejected.", "تم رفض طلب الرصيد."],
  CashBalanceLoadFailed: ["The balance approval could not be loaded.", "تعذّر تحميل موافقة الرصيد."],
  CashBalanceQueueTitle: ["Unpaid balances on cash deals", "الأرصدة غير المدفوعة في الصفقات النقدية"],
  CashBalanceQueueDesc: [
    "Salespeople ask to hand over a cash car before the customer pays the rest. Approve only if you accept the customer owing this amount until the promised date.",
    "يطلب مندوبو المبيعات تسليم مركبة نقدية قبل أن يدفع العميل الباقي. وافق فقط إذا قبلت أن يبقى هذا المبلغ مستحقًا على العميل حتى التاريخ الموعود.",
  ],
  CashBalanceQueueLoading: ["Loading balance requests…", "جارٍ تحميل طلبات الرصيد…"],
  CashBalanceQueueEmpty: ["No balance request is waiting for a decision.", "لا توجد طلبات رصيد بانتظار القرار."],
  CashBalanceQueueLoadMore: ["Load more", "تحميل المزيد"],
  CashBalanceQueueLoadingMore: ["Loading more…", "جارٍ تحميل المزيد…"],
  CashBalanceQueueLoadFailed: ["Balance requests could not be loaded.", "تعذّر تحميل طلبات الرصيد."],
  SaleReceiptsTitle: ["Receipts recorded on this invoice", "الدفعات المسجّلة على هذه الفاتورة"],
  SaleReceiptsLoading: ["Loading receipts…", "جارٍ تحميل الدفعات…"],
  SaleReceiptsEmpty: ["No receipt has been recorded on this invoice yet.", "لم تُسجَّل أي دفعة على هذه الفاتورة بعد."],
  SaleReceiptsLoadFailed: ["Receipts could not be loaded.", "تعذّر تحميل الدفعات."],
  SaleReceiptsTruncated: [
    "This invoice has more receipts than can be listed here; older receipts are not shown.",
    "لهذه الفاتورة دفعات أكثر مما يمكن عرضه هنا؛ لا تظهر الدفعات الأقدم.",
  ],
  SaleReceiptRecordedBy: ["Recorded by", "سجّلها"],
  SaleReceiptStatus_POSTED: ["Recorded", "مسجّلة"],
  SaleReceiptStatus_VOIDED: ["Voided", "ملغاة"],
  SaleReceiptVoidAction: ["Void receipt", "إلغاء الدفعة"],
  SaleReceiptVoidTitle: ["Void this receipt?", "هل تريد إلغاء هذه الدفعة؟"],
  SaleReceiptVoidWarning: [
    "Voiding reverses everything this receipt recorded and reopens its amount on the sale invoice. It cannot be undone: if the money was really received, record the receipt again.",
    "يعكس الإلغاء كل ما سجّلته هذه الدفعة ويعيد مبلغها مستحقًا على فاتورة البيع. لا يمكن التراجع عنه: إذا كان المبلغ قد استُلم فعلًا فسجّل الدفعة من جديد.",
  ],
  SaleReceiptVoidReason: ["Reason for voiding", "سبب الإلغاء"],
  SaleReceiptVoidConfirm: ["Void this receipt", "تأكيد إلغاء الدفعة"],
  SaleReceiptVoidOwnerSelf: [
    "You recorded this receipt yourself. As the owner you may void it, and it will be recorded as the owner voiding his own receipt.",
    "أنت من سجّل هذه الدفعة. بصفتك المالك يمكنك إلغاؤها، وسيُسجَّل ذلك على أنه إلغاء المالك لدفعة سجّلها بنفسه.",
  ],
  SaleReceiptVoidOwnRefused: [
    "You recorded this receipt, so another finance manager must void it.",
    "أنت من سجّل هذه الدفعة، لذا يجب أن يلغيها مدير مالي آخر.",
  ],
  SaleReceiptVoided: ["Receipt voided.", "تم إلغاء الدفعة."],
  SaleReceiptVoidFailed: ["The receipt could not be voided. Try again.", "تعذّر إلغاء الدفعة. حاول مرة أخرى."],
  SaleReceiptVoidedByOwner: ["Voided by the owner on his own receipt", "ألغاها المالك على دفعة سجّلها بنفسه"],
  HeldCommissionsTitle: ["Commissions held until the sale is paid", "عمولات معلّقة حتى سداد البيع"],
  HeldCommissionsDesc: [
    "Payroll pays these commissions only after the customer settles the sale invoice. They stay recorded as owed in the books.",
    "لا تدفع الرواتب هذه العمولات إلا بعد أن يسدد العميل فاتورة البيع. تبقى مسجّلة كمستحقة في الدفاتر.",
  ],
  HeldCommissionsLoading: ["Loading held commissions…", "جارٍ تحميل العمولات المعلّقة…"],
  HeldCommissionsEmpty: ["No commission is held.", "لا توجد عمولات معلّقة."],
  HeldCommissionsLoadFailed: ["Held commissions could not be loaded.", "تعذّر تحميل العمولات المعلّقة."],
  HeldCommissionsSalesperson: ["Salesperson", "مندوب المبيعات"],
  HeldCommissionsSaleDate: ["Sale date", "تاريخ البيع"],
  HeldCommissionsAmount: ["Commission", "العمولة"],
  HeldCommissionsOutstanding: ["Customer still owes", "المتبقي على العميل"],
  HeldCommissionsReason: ["Why held", "سبب التعليق"],
  HeldCommissionsOpenSale: ["Open sale", "فتح البيع"],
  HeldCommissionReason_INVOICE_UNSETTLED: [
    "The customer has not paid the sale invoice in full.",
    "لم يسدد العميل فاتورة البيع بالكامل.",
  ],
  HeldCommissionReason_INVOICE_UNPROVABLE: [
    "The sale invoice cannot be verified, so the commission stays held.",
    "لا يمكن التحقق من فاتورة البيع، لذا تبقى العمولة معلّقة.",
  ],
  HeldCommissionsTruncated: [
    "The list stopped at its limit, so more commissions may be held than are shown.",
    "توقفت القائمة عند حدها الأقصى، لذا قد توجد عمولات معلّقة أكثر مما يظهر.",
  ],
});

export const cashDealBalanceEn = messages.en;
export const cashDealBalanceAr = messages.ar;
