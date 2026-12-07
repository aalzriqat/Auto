import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-968: refusal texts for the cash-deal balance approval and the live handover gate, kept apart from common.ts under the file-size ratchet. */
const messages = defineBilingualMessages({
  ServerError_SALE_INVOICE_RECEIPT_CASH_ONLY: [
    "Only a cash sale's invoice can receive a payment recorded against it. A financed or leased deal is paid through its own financing steps. Nothing has been changed.",
    "يمكن تسجيل دفعة على فاتورة البيع النقدي فقط. الصفقة الممولة أو المؤجرة تُسدَّد عبر خطوات التمويل الخاصة بها. لم يتم تغيير أي شيء.",
  ],
  ServerError_SALE_INVOICE_CHEQUE_DISABLED: [
    "A cheque cannot be used against a sale invoice during the pilot, because a cleared cheque cannot be returned yet. Record the payment in cash or as a bank transfer instead. Nothing has been changed.",
    "لا يمكن استخدام شيك على فاتورة البيع خلال المرحلة التجريبية، لأن الشيك بعد تسويته لا يمكن إرجاعه بعد. سجّل الدفعة نقدًا أو بحوالة بنكية بدلًا من ذلك. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_NOT_ELIGIBLE: [
    "This receipt cannot be voided from here. Only a payment recorded against a cash sale's invoice, and not yet part of a bank-cleared cheque, a customer payout or a reconciled cashier day, can be voided. Nothing has been changed.",
    "لا يمكن إلغاء هذه الدفعة من هنا. يمكن إلغاء الدفعة المسجلة على فاتورة بيع نقدي فقط، بشرط ألا تكون جزءًا من شيك تمت تسويته أو من دفعة مردودة للعميل أو من يوم صندوق تمت مطابقته. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_AFTER_CREDIT_REFUND: [
    "Part of this receipt was already paid back to the customer, so it cannot be voided. An accountant must recover and reconcile that payout first. Nothing has been changed.",
    "تم رد جزء من هذه الدفعة إلى العميل، لذا لا يمكن إلغاؤها. على المحاسب استرداد تلك الدفعة وتسويتها أولًا. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_SELF_REFUSED: [
    "A receipt cannot be voided by the person who recorded it. Ask another finance manager to void it. Nothing has been changed.",
    "لا يمكن إلغاء الدفعة من قبل الشخص الذي سجّلها. اطلب من مدير مالي آخر إلغاءها. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_PERIOD_CLOSED: [
    "There is no open accounting period for today, so the receipt cannot be voided now. Ask an accountant to open the period first. Nothing has been changed.",
    "لا توجد فترة محاسبية مفتوحة لهذا اليوم، لذا لا يمكن إلغاء الدفعة الآن. اطلب من المحاسب فتح الفترة أولًا. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_COMMISSION_PAID: [
    "The commission on this sale was already paid because this receipt settled its invoice, so the receipt cannot be voided. An accountant must make a manual correction. Nothing has been changed.",
    "تم دفع عمولة هذا البيع بعد أن سددت هذه الدفعة فاتورته، لذا لا يمكن إلغاء الدفعة. على المحاسب إجراء تصحيح يدوي. لم يتم تغيير أي شيء.",
  ],
  ServerError_RECEIPT_VOID_SESSION_REFUSED: [
    "A receipt cannot be voided from a support or impersonation session. Nothing has been changed.",
    "لا يمكن إلغاء الدفعة من جلسة دعم أو انتحال. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_UNAVAILABLE: [
    "Approving an unpaid balance on a cash deal is not available yet. Nothing has been changed.",
    "الموافقة على رصيد غير مدفوع في صفقة نقدية غير متاحة بعد. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_NOT_FOUND: [
    "Balance approval or application not found. Nothing has been changed.",
    "لم يتم العثور على موافقة الرصيد أو الطلب. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_NOT_PENDING: [
    "This balance approval has already been decided. Nothing has been changed.",
    "تم البت في موافقة الرصيد هذه مسبقًا. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_NO_BALANCE: [
    "This deal has no unpaid balance to approve. Nothing has been changed.",
    "لا يوجد رصيد غير مدفوع في هذه الصفقة للموافقة عليه. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_OUT_OF_SCOPE: [
    "An unpaid balance can be approved only for an approved cash application with one stock vehicle and no trade-in, tax, fees, warranty or GAP. Nothing has been changed.",
    "يمكن الموافقة على رصيد غير مدفوع فقط في طلب نقدي معتمد لمركبة واحدة من المخزون دون مبادلة أو ضريبة أو رسوم أو ضمان أو GAP. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_INVALID_DATE: [
    "Register a promised payment date that has not passed before requesting a balance approval. Nothing has been changed.",
    "سجّل تاريخ دفع موعودًا لم يمضِ قبل طلب موافقة الرصيد. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_SELF_APPROVAL_REFUSED: [
    "You cannot approve your own request, and the deal's salesperson cannot approve it. Another approver must decide. Nothing has been changed.",
    "لا يمكنك الموافقة على طلبك بنفسك، ولا يمكن لمندوب المبيعات في الصفقة الموافقة عليه. يجب أن يقرر موافق آخر. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_SESSION_REFUSED: [
    "A balance approval cannot be requested, decided or cancelled from an impersonated session. Nothing has been changed.",
    "لا يمكن طلب موافقة الرصيد أو البت فيها أو إلغاؤها من جلسة انتحال. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_TERMS_CHANGED: [
    "The deal's amounts or promised date changed after this request. Request a new balance approval. Nothing has been changed.",
    "تغيّرت مبالغ الصفقة أو التاريخ الموعود بعد هذا الطلب. اطلب موافقة رصيد جديدة. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_INVALID: [
    "This deal has an unpaid balance and no valid approval for it. Get the balance approved, or record the payment as a deposit. Nothing has been changed.",
    "في هذه الصفقة رصيد غير مدفوع ولا توجد موافقة سارية عليه. احصل على موافقة الرصيد أو سجّل الدفعة كعربون. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_NOT_CANCELLABLE: [
    "Only a pending or approved balance approval that has not been used can be cancelled. Nothing has been changed.",
    "لا يمكن إلغاء إلا موافقة رصيد معلّقة أو موافق عليها ولم تُستخدم بعد. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER: [
    "The vehicle has already been handed over, so this balance approval can no longer be cancelled or replaced. Finalize the deal. Nothing has been changed.",
    "تم تسليم المركبة بالفعل، لذا لا يمكن إلغاء موافقة الرصيد هذه أو استبدالها بعد الآن. أتمم الصفقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_PENDING_LOCKED_AFTER_HANDOVER: [
    "The vehicle has already been handed over, so this pending balance request can no longer be cancelled. Reject it instead. Nothing has been changed.",
    "تم تسليم المركبة بالفعل، لذا لا يمكن إلغاء طلب الرصيد المعلّق هذا بعد الآن. ارفضه بدلًا من ذلك. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_TERMS_LOCKED_AFTER_HANDOVER: [
    "The vehicle has already been handed over under an approved balance, so the amounts and promised date it was approved for can no longer be changed. Finalize the deal, or cancel it. Nothing has been changed.",
    "تم تسليم المركبة بالفعل بموجب رصيد موافق عليه، لذا لا يمكن تغيير المبالغ والتاريخ الموعود الذي تمت الموافقة عليه. أتمم الصفقة أو ألغها. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_APPROVAL_REASON_REQUIRED: [
    "Give a reason of at most 500 characters. Nothing has been changed.",
    "اذكر سببًا لا يزيد عن 500 حرف. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_BALANCE_SINGLE_VEHICLE_ONLY: [
    "An unpaid balance cannot be approved on a sale with more than one vehicle. Nothing has been changed.",
    "لا يمكن الموافقة على رصيد غير مدفوع في بيع يتضمن أكثر من مركبة. لم يتم تغيير أي شيء.",
  ],
  ServerError_CASH_HANDOVER_BALANCE_UNAPPROVED: [
    "This cash deal still has an unpaid balance. Record the payment as a deposit, or get the balance approved, before handing over the vehicle. Nothing has been changed.",
    "ما زال في هذه الصفقة النقدية رصيد غير مدفوع. سجّل الدفعة كعربون أو احصل على موافقة الرصيد قبل تسليم المركبة. لم يتم تغيير أي شيء.",
  ],
  // SCRUM-1098: createFromQuote refusals (convex/utils/quoteIntakeRefusals.ts).
  ServerError_CASH_DEAL_SOURCED_VEHICLE_REFUSED: [
    "A consigned car cannot be sold through a cash deal. Use Submit Sale for this car. Nothing has been changed.",
    "لا يمكن بيع سيارة بالأمانة عبر صفقة نقدية. استخدم «إرسال البيع» لهذه السيارة. لم يتم تغيير أي شيء.",
  ],
  ServerError_APPLICATION_SINGLE_VEHICLE_ONLY: [
    "Finance applications currently support exactly one vehicle.",
    "تدعم طلبات التمويل حاليًا مركبة واحدة فقط.",
  ],
  ServerError_APPLICATION_ALREADY_EXISTS_FOR_QUOTE: [
    "An application already exists for this quote.",
    "يوجد طلب بالفعل لهذا العرض.",
  ],
  ServerError_VEHICLE_HAS_ACTIVE_APPLICATION: [
    "This vehicle already has an active finance application. Cancel it before starting a new one.",
    "لدى هذه المركبة طلب تمويل نشط بالفعل. ألغِه قبل بدء طلب جديد.",
  ],
});

export const cashBalanceApprovalErrorsEn = messages.en;
export const cashBalanceApprovalErrorsAr = messages.ar;
