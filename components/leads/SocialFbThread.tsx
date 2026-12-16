import { Loader2, RefreshCw } from "lucide-react";

import type { Doc } from "@/convex/_generated/dataModel";
import type { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { leadDate } from "./leadDates";

interface SocialFbThreadProps {
  fbMessages: Doc<"facebookMessages">[] | undefined;
  syncing: boolean;
  handleSyncHistory: () => void | Promise<void>;
  t: ReturnType<typeof useLanguage>["t"];
  locale: ReturnType<typeof useLanguage>["locale"];
}

export function SocialFbThread({
  fbMessages,
  syncing,
  handleSyncHistory,
  t,
  locale,
}: SocialFbThreadProps) {
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">
          {fbMessages === undefined || syncing
            ? t("Loading")
            : t("LeadMessageCount").replace(
                "{count}",
                String(fbMessages.length),
              )}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 text-xs px-2"
          onClick={handleSyncHistory}
          disabled={syncing}
        >
          {syncing ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          {syncing ? t("Loading") : t("ChatInboxSync")}
        </Button>
      </div>

      {fbMessages !== undefined && fbMessages.length === 0 && !syncing && (
        <p className="text-sm text-muted-foreground">{t("NoConversation")}</p>
      )}

      {fbMessages?.map((msg: Doc<"facebookMessages">, index) => (
        <div
          key={msg._id}
          className={`flex ${fbMessages[index - 1]?.direction === msg.direction ? "mt-1" : "mt-3"} ${msg.direction === "out" ? "justify-end" : "justify-start"}`}
        >
          <div
            className={`max-w-[80%] rounded-2xl px-3 py-2 space-y-0.5 ${
              msg.direction === "out"
                ? "bg-indigo-600 text-white rounded-ee-sm"
                : "bg-muted rounded-es-sm"
            }`}
          >
            {msg.text && (
              <p dir="auto" className="text-sm break-words whitespace-pre-wrap">
                {msg.text}
              </p>
            )}
            <p
              className={`text-xs ${msg.direction === "out" ? "text-indigo-50" : "text-muted-foreground"}`}
            >
              {leadDate(msg.timestamp, locale, true)}
            </p>
          </div>
        </div>
      ))}
    </>
  );
}
