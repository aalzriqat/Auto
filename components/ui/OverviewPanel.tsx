import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function OverviewPanel({
  children,
  featured = false,
  className,
}: {
  children: ReactNode;
  featured?: boolean;
  className?: string;
}) {
  return (
    <section
      className={cn(
        featured
          ? "relative flex min-w-0 flex-col gap-4 rounded-2xl bg-linear-to-br from-[#182343] via-[#202c60] to-[#373887] p-4 text-white shadow-sm sm:p-6"
          : "min-w-0 rounded-2xl border bg-card p-4 shadow-xs sm:p-6",
        className,
      )}
    >
      {children}
    </section>
  );
}
export function IconTile({
  icon: Icon,
  color,
}: {
  icon: LucideIcon;
  color: string;
}) {
  return (
    <span className={"rounded-xl p-2.5 " + color}>
      <Icon size={19} aria-hidden />
    </span>
  );
}
