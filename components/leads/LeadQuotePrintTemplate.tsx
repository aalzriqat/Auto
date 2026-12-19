"use client";

import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  DocumentLetterhead,
  type OrgBranding,
} from "@/components/print/DocumentLetterhead";

interface LeadQuotePrintTemplateProps {
  customerName: string;
  vehicleSummary: string;
  estimatedPrice?: number | null;
  dateStr: string;
  orgBranding?: OrgBranding;
}

/** Quick, informal price estimate printed directly from a lead — no VIN or persisted quote row yet. */
export function LeadQuotePrintTemplate({
  customerName,
  vehicleSummary,
  estimatedPrice,
  dateStr,
  orgBranding,
}: LeadQuotePrintTemplateProps) {
  const { t, isRtl } = useLanguage();
  const currencyLabel = orgBranding?.currencySymbol ?? "JOD";

  return (
    <div
      id="lead-quote-pdf-content"
      className="hidden print:block absolute inset-0 bg-white w-[210mm] h-[297mm] mx-auto text-black p-12  box-border"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <DocumentLetterhead
        variant="quote"
        orgBranding={orgBranding}
        rightSlot={
          <p>
            {t("Date")}: {dateStr}
          </p>
        }
      />

      <div className="mt-8 mb-6 border-t-4 border-[#202c60] pt-6">
        <p className="text-sm text-[#4a5565]">{t("PreparedFor")}</p>
        <p className="text-lg font-bold">{customerName}</p>
      </div>

      <div className="mb-8">
        <h2 className="text-sm font-semibold uppercase text-[#6a7282] mb-2">
          {t("VehicleSpecs")}
        </h2>
        <p className="text-base"><bdi>{vehicleSummary}</bdi></p>
      </div>

      <div className="mb-8">
        <h2 className="text-sm font-semibold uppercase text-[#6a7282] mb-2">
          {t("EstimatedPricing")}
        </h2>
        <p className="mt-3 rounded-xl bg-[#f1f5f9] p-6 text-3xl font-bold text-[#1e1b4b]">
          {estimatedPrice == null ? (
            "—"
          ) : (
            <bdi dir="ltr">
              {estimatedPrice.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 20,
              })}{" "}
              {currencyLabel}
            </bdi>
          )}
        </p>
      </div>

      <p className="text-xs text-[#6a7282] mt-12">{t("QuoteValidityNote")}</p>
    </div>
  );
}
