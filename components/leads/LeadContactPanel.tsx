import { Car, User } from "lucide-react";
import type { FunctionReturnType } from "convex/server";

import { api } from "@/convex/_generated/api";
import type { useLanguage } from "@/components/providers/LanguageProvider";
import { OverviewPanel } from "@/components/ui/OverviewPanel";
import { formatMoneyDisplay } from "@/lib/moneyDisplay";
import { translateVehicleStatus } from "@/lib/i18n/statusLabels";

type LeadDetail = NonNullable<FunctionReturnType<typeof api.leads.get>>;

interface LeadContactPanelProps {
  customer: LeadDetail["customer"] | undefined;
  vehicle: LeadDetail["vehicle"] | undefined;
  t: ReturnType<typeof useLanguage>["t"];
  locale: ReturnType<typeof useLanguage>["locale"];
}

export function LeadContactPanel({
  customer,
  vehicle,
  t,
  locale,
}: Readonly<LeadContactPanelProps>) {
  return (
    <OverviewPanel className="gap-4 divide-y p-4 sm:p-5">
      <section className="pb-4 last:pb-0">
        <h2 className="flex items-center gap-2 font-semibold">
          <User className="h-4 w-4" />
          {t("Customer")}
        </h2>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">{t("Name")}</dt>
            <dd>
              {customer ? `${customer.firstName} ${customer.lastName}` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Phone")}</dt>
            <dd>
              <bdi dir="ltr">{customer?.phone || "—"}</bdi>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Email")}</dt>
            <dd>
              <bdi dir="ltr">{customer?.email || "—"}</bdi>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Address")}</dt>
            <dd>{customer?.address || "—"}</dd>
          </div>
        </dl>
      </section>
      <section className="pb-4 last:pb-0">
        <h2 className="flex items-center gap-2 font-semibold">
          <Car className="h-4 w-4" />
          {t("VehicleOfInterest")}
        </h2>
        {vehicle ? (
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">{t("Vehicle")}</dt>
              <dd>
                <bdi>
                  {vehicle.year} {vehicle.make} {vehicle.model}
                </bdi>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("VIN")}</dt>
              <dd className="text-xs">
                <bdi>{vehicle.vin || t("VinPending")}</bdi>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Price")}</dt>
              <dd>
                <bdi dir="ltr">
                  {vehicle.sellingPrice == null
                    ? "—"
                    : formatMoneyDisplay(vehicle.sellingPrice, "JOD", locale)}
                </bdi>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Status")}</dt>
              <dd>{translateVehicleStatus(vehicle.status, t)}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            {t("NoVehicleSelectedForLead")}
          </p>
        )}
      </section>
    </OverviewPanel>
  );
}
