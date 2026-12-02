import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-968: refusal texts for the cash-deal balance approval and the live handover gate, kept apart from common.ts under the file-size ratchet. */
const messages = defineBilingualMessages({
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
});

export const cashBalanceApprovalErrorsEn = messages.en;
export const cashBalanceApprovalErrorsAr = messages.ar;
