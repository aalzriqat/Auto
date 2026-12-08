import { defineBilingualMessages } from "../../defineBilingualMessages";

export const financeSetOffMessages = defineBilingualMessages({
  // SCRUM-1068: settling the finance-company forward by set-off (convex/utils/financeSetOffMessages.ts).
  ServerError_FORWARD_SET_OFF_NOT_CLOSED: [
    "A payment to the finance company can be settled by set-off only on a closed financed deal. Nothing has been changed.",
    "لا يمكن تسوية الدفعة المستحقة لشركة التمويل بالمقاصة إلا في صفقة تمويل مغلقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_PLAN_UNSUPPORTED: [
    "This deal was not finalized on the current sale plan through the dealership, so its payment to the finance company cannot be settled by set-off. A manager reviews the deal. Nothing has been changed.",
    "لم تُنجَز هذه الصفقة وفق خطة البيع الحالية عبر المعرض، لذلك لا يمكن تسوية دفعتها لشركة التمويل بالمقاصة. يراجع المدير الصفقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_NOT_DUE: [
    "Nothing is due to the finance company on this deal, so there is nothing to set off. Nothing has been changed.",
    "لا يوجد مبلغ مستحق لشركة التمويل في هذه الصفقة، لذلك لا شيء للمقاصة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_AMOUNT_TOO_LARGE: [
    "What the dealership owes the finance company is not smaller than what the company owes the dealership, so it cannot be set off against it. An accountant reviews the deal. Nothing has been changed.",
    "المبلغ الذي يدين به المعرض لشركة التمويل ليس أقل مما تدين به الشركة للمعرض، لذلك لا يمكن إجراء المقاصة. يراجع المحاسب الصفقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_FORWARD_NOT_DUE: [
    "A payment to the finance company is already recorded, queued or being taken back on this deal. Resolve it first. Nothing has been changed.",
    "توجد دفعة لشركة التمويل مسجّلة أو في الانتظار أو قيد الاسترجاع على هذه الصفقة. عالجها أولاً. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_DISBURSED: [
    "The finance company's payment to the dealership is already confirmed, so the amount owed to the company can no longer be set off. Nothing has been changed.",
    "تم تأكيد دفعة شركة التمويل للمعرض مسبقاً، لذلك لم يعد ممكناً إجراء المقاصة بالمبلغ المستحق للشركة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN: [
    "The finance company's receivable on this deal is not open and untouched, so the amount owed to the company cannot be set off against it. An accountant reviews the deal. Nothing has been changed.",
    "ذمة شركة التمويل على هذه الصفقة ليست مفتوحة وغير ممسوسة، لذلك لا يمكن إجراء المقاصة عليها. يراجع المحاسب الصفقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_PERIOD_CLOSED: [
    "The accounting period is not open today, so the set-off cannot be posted now. An accountant opens the period first. Nothing has been changed.",
    "الفترة المحاسبية غير مفتوحة اليوم، لذلك لا يمكن ترحيل المقاصة الآن. يفتح المحاسب الفترة أولاً. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_CHEQUE_FACE: [
    "The finance company's cheque on file does not match the net amount it will pay. Correct the expected payment first, then try again. Nothing has been changed.",
    "شيك شركة التمويل المسجّل لا يطابق المبلغ الصافي الذي ستدفعه. صحّح الدفعة المتوقعة أولاً ثم حاول مرة أخرى. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_STALE: [
    "This request no longer matches the deal: the amount due changed, or the request was already decided. Open the deal again. Nothing has been changed.",
    "لم يعد هذا الطلب يطابق الصفقة: تغيّر المبلغ المستحق أو تم البتّ في الطلب. افتح الصفقة من جديد. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_NOT_POSTABLE: [
    "The books are not ready to post this set-off: the chart of accounts is not set up or an account is not mapped. An accountant resolves it first. Nothing has been changed.",
    "الدفاتر غير جاهزة لترحيل هذه المقاصة: دليل الحسابات غير مُعدّ أو أحد الحسابات غير مربوط. يعالج المحاسب ذلك أولاً. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_NOT_POSTED: [
    "The set-off could not be confirmed as posted on the books, so it was not recorded. Nothing has been changed. An accountant reviews the deal.",
    "تعذّر التأكد من ترحيل المقاصة في الدفاتر، لذلك لم تُسجَّل. لم يتم تغيير أي شيء، ويراجع المحاسب الصفقة.",
  ],
  ServerError_FORWARD_SET_OFF_SECOND_PERSON: [
    "A set-off must be approved by a different person than the one who requested it, and not from a support session. Nothing has been changed.",
    "يجب أن يعتمد المقاصة شخص غير الذي طلبها، ولا يجوز الاعتماد من جلسة دعم. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_REQUEST_PENDING: [
    "A set-off request is already waiting for approval on this deal. Approve or cancel it first. Nothing has been changed.",
    "يوجد طلب مقاصة بانتظار الاعتماد على هذه الصفقة. اعتمده أو ألغِه أولاً. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_REQUEST_STATE: [
    "This set-off request is no longer waiting for a decision. Nothing has been changed.",
    "لم يعد طلب المقاصة هذا بانتظار قرار. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_TEXT_REQUIRED: [
    "Give the reference of the finance company's settlement advice and the reason, each at most 500 characters. Nothing has been changed.",
    "اكتب مرجع إشعار التسوية الصادر عن شركة التمويل والسبب، على ألا يتجاوز كل منهما 500 حرف. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_NOT_RETURNABLE: [
    "A set-off is not money the finance company paid, so it cannot be reported as returned. Take it back instead. Nothing has been changed.",
    "المقاصة ليست مبلغاً دفعته شركة التمويل، لذلك لا يمكن تسجيلها كمرتجعة. استرجعها بدلاً من ذلك. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_REVERSAL_UNPROVEN: [
    "The reversal of the set-off could not be confirmed as posted on the books now, so it was not recorded. Nothing has been changed. An accountant reviews the deal.",
    "تعذّر التأكد من ترحيل عكس المقاصة في الدفاتر الآن، لذلك لم يُسجَّل. لم يتم تغيير أي شيء، ويراجع المحاسب الصفقة.",
  ],
  ServerError_FORWARD_SET_OFF_VERSION_LIMIT: [
    "This deal has been paid, settled and taken back too many times. An accountant reviews the deal. Nothing has been changed.",
    "تم تسجيل دفعات هذه الصفقة وتسويتها واسترجاعها مرات كثيرة جداً. يراجع المحاسب الصفقة. لم يتم تغيير أي شيء.",
  ],
  ServerError_FORWARD_SET_OFF_RECEIPT_SHAPE: [
    "This deal's receivable carries a settlement that is not exactly the recorded set-off, so the finance company's payment cannot be received. Nothing has been changed. An accountant reviews the deal.",
    "تحمل ذمة هذه الصفقة تسوية لا تطابق المقاصة المسجّلة تماماً، لذلك لا يمكن استلام دفعة شركة التمويل. لم يتم تغيير أي شيء، ويراجع المحاسب الصفقة.",
  ],
});
