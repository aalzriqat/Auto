import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1083: refusal text for the November 2026 close entries; the English must match convex/accounting/scrum1083CloseEntry.ts. */
const messages = defineBilingualMessages({
  ServerError_NOVEMBER_CLOSE_NOT_REVERSIBLE: [
    "An entry of the November 2026 close cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.",
    "لا يمكن عكس قيد من إقفال نوفمبر 2026 من هنا. أي تصحيح يحتاج إلى قرار مستقل من المالك. لم يتغيّر أي شيء.",
  ],
});

export const scrum1083ErrorsEn = messages.en;
export const scrum1083ErrorsAr = messages.ar;
