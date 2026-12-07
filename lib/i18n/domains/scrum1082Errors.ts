import { defineBilingualMessages } from "../defineBilingualMessages";

/** SCRUM-1082: refusal text for the duplicated opening stock retirement; the English must match convex/accounting/scrum1082EstarEvent.ts. */
const messages = defineBilingualMessages({
  ServerError_ESTAR_RETIRED_NOT_REVERSIBLE: [
    "The retirement of the duplicated opening stock row cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.",
    "لا يمكن عكس سحب صف المخزون الافتتاحي المكرر من هنا. أي تصحيح يحتاج إلى قرار مستقل من المالك. لم يتغيّر أي شيء.",
  ],
  ServerError_ESTAR_RETIRED_VEHICLE_STAYS_ARCHIVED: [
    "This vehicle is the duplicated opening stock row that was retired from stock. It cannot be restored. Nothing was changed.",
    "هذه المركبة هي صف المخزون الافتتاحي المكرر الذي سُحب من المخزون. لا يمكن استعادتها. لم يتغيّر أي شيء.",
  ],
  ServerError_ESTAR_RETIRED_VEHICLE_NOT_DELETABLE: [
    "This vehicle is the duplicated opening stock row that was retired from stock. It cannot be deleted. Nothing was changed.",
    "هذه المركبة هي صف المخزون الافتتاحي المكرر الذي سُحب من المخزون. لا يمكن حذفها. لم يتغيّر أي شيء.",
  ],
});

export const scrum1082ErrorsEn = messages.en;
export const scrum1082ErrorsAr = messages.ar;