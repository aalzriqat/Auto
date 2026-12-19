"use client";
import { useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./dialog";
import { IconTile } from "./OverviewPanel";
import { cn } from "@/lib/utils";

// A scrollable body keeps the action row reachable on short screens.
export function ActionDialog({
  open,
  onOpenChange,
  icon,
  title,
  description,
  children,
  actions,
  danger,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: LucideIcon;
  title: string;
  description: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  danger?: boolean;
  wide?: boolean;
}) {
  const origin = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={() => {
          origin.current = document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={(event) => {
          if (origin.current?.isConnected) {
            event.preventDefault();
            origin.current.focus();
          }
        }}
        className={cn(
          "flex max-h-[92dvh] w-[calc(100%-1.5rem)] flex-col gap-0 overflow-hidden rounded-2xl bg-card p-0 [overflow-wrap:anywhere] sm:rounded-2xl",
          wide ? "max-w-2xl" : "max-w-md",
        )}
      >
        <header className="flex items-start gap-3 border-b p-4 pe-10 sm:p-5 sm:pe-12">
          <IconTile
            icon={icon}
            color={
              danger
                ? "bg-rose-500/10 text-rose-700 dark:text-rose-300"
                : "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
            }
          />
          <div>
            <DialogTitle className="text-lg tracking-normal">
              {title}
            </DialogTitle>
            <DialogDescription className="mt-1 text-sm">
              {description}
            </DialogDescription>
          </div>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {children}
        </div>
        {actions && (
          <footer className="flex flex-wrap justify-end gap-2 border-t bg-muted/25 p-4">
            {actions}
          </footer>
        )}
      </DialogContent>
    </Dialog>
  );
}
