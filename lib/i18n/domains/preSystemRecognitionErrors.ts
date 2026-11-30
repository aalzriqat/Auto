import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-997: refusal texts for the pre-system sales and cost recognition codes; the English must match convex/accounting/preSystemRecognition.ts. */
const messages = defineBilingualMessages({
  ServerError_PRE_SYSTEM_FIGURES: ["Enter either sales and cost of sales, with sales higher than cost, or the net result alone. All amounts must be whole and positive.", "أدخل إما المبيعات وتكلفة المبيعات على أن تكون المبيعات أعلى من التكلفة، أو صافي النتيجة وحده. يجب أن تكون كل المبالغ صحيحة وموجبة."],
  ServerError_PRE_SYSTEM_CEILING: ["The margin is higher than the profit carried in the opening entry. Review the figures. Nothing was posted.", "هامش الربح أعلى من الأرباح المرحّلة في قيد الافتتاح. راجع الأرقام. لم يُرحَّل أي شيء."],
  ServerError_PRE_SYSTEM_REASON: ["Enter a reason of up to 500 characters.", "أدخل سبباً لا يتجاوز 500 حرف."],
  ServerError_PRE_SYSTEM_AUTHORITY: ["Finance management permission is required, and a support session cannot do this.", "تلزم صلاحية إدارة المالية، ولا يمكن لجلسة الدعم تنفيذ هذا."],
  ServerError_PRE_SYSTEM_WINDOW: ["The opening entry is dated on the first day of its month, so there are no earlier days to recognise.", "قيد الافتتاح مؤرخ في أول يوم من الشهر، فلا توجد أيام سابقة للاعتراف بها."],
  ServerError_PRE_SYSTEM_PENDING: ["A request is already waiting for a decision.", "يوجد طلب بانتظار القرار."],
  ServerError_PRE_SYSTEM_SECOND_PERSON: ["A different authorised user must approve this request.", "يجب أن يعتمد هذا الطلب مستخدم مخوّل آخر غير مقدّم الطلب."],
  ServerError_PRE_SYSTEM_FIGURES_CHANGED: ["The figures changed since you reviewed them. Review the updated figures and try again. Nothing was posted.", "تغيّرت الأرقام منذ مراجعتك. راجع الأرقام المحدّثة وحاول مجدداً. لم يُرحَّل أي شيء."],
  ServerError_PRE_SYSTEM_PERIOD: ["The accounting period of the opening entry is closed or not open. Nothing was posted.", "الفترة المحاسبية لقيد الافتتاح مغلقة أو غير مفتوحة. لم يُرحَّل أي شيء."],
  ServerError_PRE_SYSTEM_NO_OPENING: ["There is no current posted opening entry to recognise against. Nothing was posted.", "لا يوجد قيد افتتاح مرحّل حالي للاعتراف عليه. لم يُرحَّل أي شيء."],
  ServerError_PRE_SYSTEM_CODE_CLASH: ["Account code 4190, 5190 or 4191 is already used by another account. Move that account to a different code first.", "رمز الحساب 4190 أو 5190 أو 4191 مستخدم لحساب آخر. انقل ذلك الحساب إلى رمز آخر أولاً."],
  ServerError_PRE_SYSTEM_STATE: ["This request is no longer waiting for a decision.", "لم يعد هذا الطلب بانتظار القرار."],
  ServerError_PRE_SYSTEM_NOT_REVERSIBLE: ["This entry cannot be reversed here. Ask finance to review a correction.", "لا يمكن عكس هذا القيد من هنا. اطلب من المسؤول المالي مراجعة تصحيح."],
  ServerError_PRE_SYSTEM_UNDO_STATE: ["This recognition cannot be undone in its current state.", "لا يمكن التراجع عن هذا الاعتراف في حالته الحالية."],
  ServerError_PRE_SYSTEM_UNAVAILABLE: ["The request could not be completed. Please try again later.", "تعذّر إكمال الطلب. حاول مجدداً لاحقاً."],
});

export const preSystemRecognitionErrorsEn = messages.en;
export const preSystemRecognitionErrorsAr = messages.ar;
