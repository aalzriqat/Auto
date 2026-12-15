"use client";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useMessenger } from "./MessengerContext";
import { IconTile } from "@/components/ui/OverviewPanel";
import { Users, BellOff, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
const STORAGE_KEY = "messenger_onboarding_seen_v1";
export function MessengerOnboarding() {
  const { t, isRtl } = useLanguage();
  const { toggleList } = useMessenger();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        setVisible(!localStorage.getItem(STORAGE_KEY));
      } catch {
        /* Browser storage unavailable */
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  function dismiss() {
    setVisible(false);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* Storage is optional */
    }
  }
  if (!visible) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>{t("InboxTeam")}</DialogTitle>
        <p className="text-sm text-muted-foreground">{t("InboxOnly")}</p>
        {(
          [
            [
              Users,
              "Open Messages in the top bar to chat privately with a colleague or start a group.",
              "افتح الرسائل من الشريط العلوي لمراسلة زميل أو إنشاء مجموعة.",
            ],
            [
              CheckCheck,
              "One tick means sent, two mean delivered. Blue ticks mean seen. In groups, avatars show who read your message.",
              "علامة واحدة للإرسال وعلامتان للتسليم. الأزرق يعني القراءة، وفي المجموعات تظهر صور من قرأ الرسالة.",
            ],
            [
              BellOff,
              "Use the bell to mute one conversation without silencing the others.",
              "استخدم الجرس لكتم محادثة واحدة دون كتم بقية المحادثات.",
            ],
          ] as const
        ).map(([Icon, en, ar]) => (
          <div
            key={en}
            className="flex items-start gap-3 text-sm leading-relaxed"
          >
            <IconTile
              icon={Icon}
              color="bg-indigo-500/10 text-indigo-600 dark:text-indigo-200"
            />
            {isRtl ? ar : en}
          </div>
        ))}
        <Button
          onClick={() => {
            dismiss();
            setTimeout(() => toggleList(), 200);
          }}
        >
          {t("Messages")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
