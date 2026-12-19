import { useLanguage } from "@/components/providers/LanguageProvider";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Send } from "lucide-react";

export function StaffComposer({
  recipient,
  body,
  onChange,
  onSend,
  inputRef,
  compact = false,
}: {
  recipient: string;
  body: string;
  onChange: (value: string) => void;
  onSend: () => void;
  inputRef: React.Ref<HTMLInputElement>;
  compact?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="shrink-0 border-t bg-card p-3">
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          value={body}
          placeholder={t("MessagesTypeHere")}
          aria-label={t("InboxTo") + " · " + recipient}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              onSend();
            }
          }}
          className="h-11 min-w-0 flex-1 rounded-xl bg-muted/50 text-sm"
        />
        <Button
          onClick={onSend}
          disabled={!body.trim()}
          aria-label={t("MessagesSend") + " · " + recipient}
          className="h-11 shrink-0 rounded-xl bg-indigo-600 px-3 text-white hover:bg-indigo-700 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
        >
          <Send className="size-4 rtl:-scale-x-100" />
          {!compact && (
            <span className="hidden lg:inline">{t("MessagesSend")}</span>
          )}
        </Button>
      </div>
    </div>
  );
}
