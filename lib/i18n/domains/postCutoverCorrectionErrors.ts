import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1019: refusal texts for the post-cutover correction codes; the English must match convex/accounting/postCutoverCorrection.ts. */
const messages = defineBilingualMessages({
  ServerError_POST_CUTOVER_NOT_REVERSIBLE: [
    "A post-cutover correction cannot be reversed here. It is undone through the correction itself. Nothing was changed.",
    "لا يمكن عكس تصحيح ما بعد الإطلاق من هنا. يُلغى عبر التصحيح نفسه. لم يتغيّر أي شيء.",
  ],
  ServerError_POST_CUTOVER_OFFSET_ACTIVE: [
    "A post-cutover correction offsets or stands on this entry. Undo that correction first, then reverse this entry. Nothing was changed.",
    "يوجد تصحيح ما بعد الإطلاق يقابل هذا القيد أو يقوم عليه. ألغِ ذلك التصحيح أولاً ثم اعكس هذا القيد. لم يتغيّر أي شيء.",
  ],
});

export const postCutoverCorrectionErrorsEn = messages.en;
export const postCutoverCorrectionErrorsAr = messages.ar;
