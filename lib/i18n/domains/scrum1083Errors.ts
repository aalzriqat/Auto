import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1083: refusal text for the November 2026 close entries; the English must match convex/accounting/scrum1083CloseEntry.ts. */
const messages = defineBilingualMessages({
  ServerError_NOVEMBER_CLOSE_NOT_REVERSIBLE: [
    "An entry of the November 2026 close cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.",
    "لا يمكن عكس قيد من إقفال نوفمبر 2026 من هنا. أي تصحيح يحتاج إلى قرار مستقل من المالك. لم يتغيّر أي شيء.",
  ],
  ServerError_NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE: [
    "This entry was written by the November 2026 close and cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.",
    "هذا القيد كتبه إقفال نوفمبر 2026 ولا يمكن عكسه من هنا. أي تصحيح يحتاج إلى قرار مستقل من المالك. لم يتغيّر أي شيء.",
  ],
  ClosePeriodWarnCloseDifferenceUnavailable: [
    "[CLOSE_DIFFERENCE_UNAVAILABLE] The balance of the November 2026 close difference account (1910) could not be verified. Review the ledger, then re-check.",
    "[CLOSE_DIFFERENCE_UNAVAILABLE] تعذر التحقق من رصيد حساب فرق إقفال نوفمبر 2026 (1910). راجع دفتر الأستاذ ثم أعد التحقق.",
  ],
  ClosePeriodWarnCloseDifferenceOpen: [
    "The November 2026 close difference account (1910) still carries an owner-approved, unexplained balance. It is visible here on purpose and is never moved automatically; reclassifying it needs its own owner ruling and a reviewed close entry.",
    "حساب فرق إقفال نوفمبر 2026 (1910) ما زال يحمل رصيداً غير مفسّر بموافقة المالك. هو ظاهر هنا عمداً ولا يُنقل تلقائياً؛ وإعادة تصنيفه تحتاج إلى قرار مستقل من المالك وقيد إقفال تتم مراجعته.",
  ],
});

export const scrum1083ErrorsEn = messages.en;
export const scrum1083ErrorsAr = messages.ar;
