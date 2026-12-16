import { FileText, Send } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { formatCustomerDateTime } from "@/components/customers/CustomerActivityTimeline";
import { QuoteDepositManager } from "@/components/deposits/QuoteDepositManager";
import { translateWorkflowStatus } from "@/lib/i18n/statusLabels";
import type { useLanguage } from "@/components/providers/LanguageProvider";
import {
  customerQuoteTotalAmount,
  isCashQuotePresentation,
  isFinancedQuotePresentation,
} from "@/components/customers/customerQuotePresentation";

export type CustomerQuote = NonNullable<
  FunctionReturnType<typeof api.customers.getRelations>
>["quotes"][number];

interface CustomerQuoteCardProps {
  quote: CustomerQuote;
  orgId: Id<"organizations"> | null;
  canViewSales: boolean;
  t: ReturnType<typeof useLanguage>["t"];
  locale: "en" | "ar";
  onDownload: (quote: CustomerQuote) => void;
  onSubmitApplication: (quote: CustomerQuote) => Promise<void>;
}

export function CustomerQuoteCard({
  quote,
  orgId,
  canViewSales,
  t,
  locale,
  onDownload,
  onSubmitApplication,
}: CustomerQuoteCardProps) {
  const localeCode = locale === "ar" ? "ar-JO" : "en-US";
  return (
    <div
      key={quote._id}
      className="bg-card shadow-sm p-4 rounded-lg border text-sm flex flex-col space-y-3"
    >
      <div className="flex justify-between items-start">
        <div>
          <span className="font-semibold text-base">{quote.vehicleDesc}</span>
          <p className="text-xs text-muted-foreground">{quote.companyName}</p>
        </div>
        <span
          className={`text-xs px-2 py-1 rounded-full font-medium ${
            quote.status === "ACCEPTED"
              ? "bg-green-100 text-green-800"
              : quote.status === "EXPIRED"
                ? "bg-red-100 text-red-800"
                : "bg-blue-100 text-blue-800"
          }`}
        >
          {translateWorkflowStatus(quote.status, t)}
        </span>
      </div>

      <div
        className={`grid grid-cols-2 ${isFinancedQuotePresentation(quote) ? "md:grid-cols-4" : ""} gap-4 bg-muted/50 p-3 rounded-md`}
      >
        <div>
          <p className="text-xs text-muted-foreground">{t("VehiclePrice")}</p>
          <p className="font-medium">
            {quote.vehiclePrice?.toLocaleString(localeCode)} {t("JOD")}
          </p>
        </div>
        {isFinancedQuotePresentation(quote) && (
          <div>
            <p className="text-xs text-muted-foreground">{t("DownPayment")}</p>
            <p className="font-medium">
              {quote.downPayment?.toLocaleString(localeCode)} {t("JOD")}
            </p>
          </div>
        )}
        {isFinancedQuotePresentation(quote) && (
          <div>
            <p className="text-xs text-muted-foreground">{t("Term")}</p>
            <p className="font-medium">
              {quote.termMonths} {t("Months")}
            </p>
          </div>
        )}
        {isFinancedQuotePresentation(quote) && (
          <div>
            <p className="text-xs text-muted-foreground">{t("ProfitRate")}</p>
            <p className="font-medium">{quote.profitRateApplied || 0}%</p>
          </div>
        )}
      </div>

      <div
        className={`grid grid-cols-2 ${isFinancedQuotePresentation(quote) ? "md:grid-cols-3" : ""} gap-4 border-t pt-3`}
      >
        <div>
          <p className="text-xs text-muted-foreground">
            {isCashQuotePresentation(quote)
              ? t("VehiclePrice")
              : t("TotalAmountDueFinanced")}
          </p>
          <p className="font-medium">
            {customerQuoteTotalAmount(quote)?.toLocaleString(localeCode, {
              minimumFractionDigits: 2,
            }) ?? "—"}{" "}
            {customerQuoteTotalAmount(quote) !== undefined ? t("JOD") : ""}
          </p>
        </div>
        {isFinancedQuotePresentation(quote) && (
          <div>
            <p className="text-xs text-muted-foreground">{t("TotalProfit")}</p>
            <p className="font-medium text-orange-600">
              {quote.totalProfit?.toLocaleString(localeCode, {
                minimumFractionDigits: 2,
              })}{" "}
              {t("JOD")}
            </p>
          </div>
        )}
        {isFinancedQuotePresentation(quote) && (
          <div className="bg-primary/10 -m-2 p-2 rounded-md text-center">
            <p className="text-xs text-primary font-medium">
              {t("MonthlyInstallment")}
            </p>
            <p className="text-lg font-bold text-primary">
              {quote.monthlyInstallment?.toLocaleString(localeCode, {
                minimumFractionDigits: 2,
              })}{" "}
              <span className="text-xs font-normal">{t("JOD")}</span>
            </p>
          </div>
        )}
      </div>

      {/* The عربون against this quote, for the life of the
                            deal — not only in the wizard session that took it.
                            A share released by a cancelled sale or a car
                            leaving the deal has to be decided somewhere, and
                            the deposits screen deliberately refuses to pay one
                            out: it belongs to the car it was put against. */}
      {orgId && canViewSales && (
        <div className="border-t pt-3">
          <QuoteDepositManager orgId={orgId} quoteId={quote._id} />
        </div>
      )}

      <div className="flex justify-between items-center text-xs text-muted-foreground pt-2">
        <div className="flex flex-col gap-0.5">
          <p>
            {t("GeneratedOn")}:{" "}
            {formatCustomerDateTime(quote.createdAt, locale)}
          </p>
          {quote.createdByUserName && (
            <p>
              {t("GeneratedBy") || "Generated By"}: {quote.createdByUserName}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1 text-primary hover:text-primary/80"
            onClick={(e) => {
              e.stopPropagation();
              onDownload(quote);
            }}
          >
            <FileText className="w-4 h-4" />
            {t("DownloadPDF")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1 bg-primary text-primary-foreground hover:bg-primary/90"
            onClick={async (e) => {
              e.stopPropagation();
              await onSubmitApplication(quote);
            }}
          >
            <Send className="w-4 h-4" />
            {t("SubmitApplication")}
          </Button>
        </div>
      </div>
    </div>
  );
}
