import { translateLeadSourceLabel } from "@/lib/i18n/defaultLabels";
import type { Locale } from "@/lib/i18n/dictionaries";

const sources: Record<string, string> = {
  "Instagram DM": "رسالة إنستغرام خاصة",
  "Facebook DM": "رسالة فيسبوك خاصة",
  "Instagram Comment": "تعليق إنستغرام",
  "Facebook Comment": "تعليق فيسبوك",
  WhatsApp: "واتساب",
  Marketplace: "السوق",
};
export function leadSource(label: string, locale: Locale) {
  if (locale === "ar" && Object.hasOwn(sources, label)) return sources[label];
  return translateLeadSourceLabel(label, locale);
}
const plural = new Intl.PluralRules("ar");
export function activityAge(days: number, locale: Locale, stale: boolean) {
  if (locale !== "ar")
    return (
      (stale ? "Inactive · " : "") +
      days +
      (days === 1 ? " day ago" : " days ago")
    );
  const forms = {
    zero: "أقل من يوم",
    one: "يوم",
    two: "يومين",
    few: days + " أيام",
    many: days + " يومًا",
    other: days + " يوم",
  };
  return (stale ? "بلا نشاط منذ " : "منذ ") + forms[plural.select(days)];
}
// The searchable selector accepts only strings for its secondary text.
export function addressLabel(value: string | undefined) {
  return value?.includes("@") ? "\u2066" + value + "\u2069" : value;
}
