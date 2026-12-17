import type { LucideIcon } from "lucide-react";
import { IconTile } from "./OverviewPanel";

export function QueueTile({
  active,
  controls,
  onClick,
  icon,
  color,
  label,
  count,
}: {
  active: boolean;
  controls: string;
  onClick: () => void;
  icon: LucideIcon;
  color: string;
  label: string;
  count: string | number;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-controls={controls}
      onClick={onClick}
      className="rounded-xl hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white aria-pressed:bg-white/20 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-white/70 flex min-w-0 items-center gap-2 p-1.5 text-start sm:gap-3 lg:px-4 lg:py-2"
    >
      <IconTile icon={icon} color={"bg-white/10 " + color} />
      <span className="flex flex-col gap-0.5">
        <span className="text-xs font-medium text-indigo-100 sm:text-sm">
          {label}
        </span>
        <strong className="text-xl leading-tight tabular-nums sm:text-2xl">
          {count}
        </strong>
      </span>
    </button>
  );
}
