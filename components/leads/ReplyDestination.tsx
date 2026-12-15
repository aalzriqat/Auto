import { useLanguage } from "@/components/providers/LanguageProvider";
import { leadSource } from "./leadDisplay";
export function ReplyDestination({
  platform,
  recipient,
}: {
  platform: "instagram" | "facebook";
  recipient?: string;
}) {
  const { locale, t } = useLanguage();
  const ig = platform === "instagram";
  const channel = leadSource(ig ? "Instagram" : "Facebook", locale);
  return (
    <div
      className={
        "flex items-center gap-2 text-xs font-semibold " +
        (!recipient
          ? "text-amber-900 dark:text-amber-200"
          : "text-indigo-800 dark:text-indigo-200")
      }
    >
      <svg viewBox="0 0 24 24" className="size-5 shrink-0" aria-hidden="true">
        {ig ? (
          <g fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="2" y="2" width="20" height="20" rx="6" />
            <circle cx="12" cy="12" r="4.5" />
            <circle cx="18" cy="6" r=".6" />
          </g>
        ) : (
          <path
            fill="currentColor"
            d="M14 23V13h3l.5-4H14V7c0-1 .4-2 2-2h2V1h-3c-3.5 0-5.5 2-5.5 5.5V9H6v4h3.5v10z"
          />
        )}
      </svg>
      <div className="[overflow-wrap:anywhere]">
        {t(recipient ? "ChatTo" : "ChatComment").replace("{channel}", channel)}{" "}
        {recipient ? (
          <bdi>{recipient}</bdi>
        ) : (
          <p className="font-medium">{t("ChatEveryone")}</p>
        )}
      </div>
    </div>
  );
}
