import { useState, type ReactNode } from "react";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
export function LeadBoundary({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  const [attempt, retry] = useState(0);
  return (
    <MoneySurfaceErrorBoundary
      key={attempt}
      fallback={
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border bg-card p-5 text-sm"
        >
          {t("LeadLoadError")}
          <Button variant="outline" onClick={() => retry(attempt + 1)}>
            {t("QueueRetry")}
          </Button>
        </div>
      }
    >
      {children}
    </MoneySurfaceErrorBoundary>
  );
}
