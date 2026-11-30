import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1054: refusal texts for moving an opening expense to prepaid; the English must match EXPENSE_PREPAID_MESSAGES in convex/accounting/openingExpenseCorrection.ts. */
const messages = defineBilingualMessages({
  ServerError_EXP_PREPAID_FIGURES: ["Enter a title, a whole positive amount and a term of 1 to 60 months.", "أدخل عنواناً ومبلغاً صحيحاً موجباً ومدة من شهر إلى 60 شهراً."],
  ServerError_EXP_PREPAID_KEY: ["This expense account cannot be spread over months. Choose another account.", "لا يمكن توزيع هذا الحساب على أشهر. اختر حساباً آخر."],
  ServerError_EXP_PREPAID_CEILING: ["The amount is higher than what the opening entry debited to this expense account, less what was already moved. Review the figures. Nothing was posted.", "المبلغ أعلى مما حمّله قيد الافتتاح على حساب المصروف هذا بعد خصم ما نُقل سابقاً. راجع الأرقام. لم يُرحَّل أي شيء."],
  ServerError_EXP_PREPAID_AUTHORITY: ["Finance management permission is required, and a support session cannot do this.", "تلزم صلاحية إدارة المالية، ولا يمكن لجلسة الدعم تنفيذ هذا."],
  ServerError_EXP_PREPAID_PENDING: ["A request is already waiting for a decision.", "يوجد طلب بانتظار القرار."],
  ServerError_EXP_PREPAID_SECOND_PERSON: ["A different authorised user must approve this request.", "يجب أن يعتمد هذا الطلب مستخدم مخوّل آخر غير مقدّم الطلب."],
  ServerError_EXP_PREPAID_FIGURES_CHANGED: ["The figures changed since you reviewed them. Review the updated figures and try again. Nothing was posted.", "تغيّرت الأرقام منذ مراجعتك. راجع الأرقام المحدّثة وحاول مجدداً. لم يُرحَّل أي شيء."],
  ServerError_EXP_PREPAID_PERIOD: ["The accounting period of the opening entry is closed or not open. Nothing was posted.", "الفترة المحاسبية لقيد الافتتاح مغلقة أو غير مفتوحة. لم يُرحَّل أي شيء."],
  ServerError_EXP_PREPAID_NO_OPENING: ["There is no current posted opening entry to correct. Nothing was posted.", "لا يوجد قيد افتتاح مرحّل حالي لتصحيحه. لم يُرحَّل أي شيء."],
  ServerError_EXP_PREPAID_STATE: ["This request is no longer waiting for a decision.", "لم يعد هذا الطلب بانتظار القرار."],
  ServerError_EXP_PREPAID_NOT_REVERSIBLE: ["This entry cannot be reversed here. Ask finance to review a correction.", "لا يمكن عكس هذا القيد من هنا. اطلب من المسؤول المالي مراجعة تصحيح."],
  ServerError_EXP_PREPAID_UNAVAILABLE: ["The request could not be completed. Please try again later.", "تعذّر إكمال الطلب. حاول مجدداً لاحقاً."],
});

export const openingExpensePrepaidErrorsEn = messages.en;
export const openingExpensePrepaidErrorsAr = messages.ar;