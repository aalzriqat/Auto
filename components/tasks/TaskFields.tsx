"use client";
import { useState } from "react";
import { ChevronDown, Check } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/components/providers/LanguageProvider";

export function DueField({
  value,
  change,
}: {
  value?: Date;
  change: (date?: Date) => void;
}) {
  const { t } = useLanguage();
  const pad = (n: number) => String(n).padStart(2, "0");
  const valid = value && Number.isFinite(value.getTime());
  const initial = valid
    ? [
        value.getFullYear(),
        pad(value.getMonth() + 1),
        pad(value.getDate()),
      ].join("-") +
      "T" +
      pad(value.getHours()) +
      ":" +
      pad(value.getMinutes())
    : "";
  return (
    <label className="grid min-w-0 gap-2 text-sm font-medium">
      {t("DueDateTime")}
      <Input
        name="dueDate"
        type="datetime-local"
        dir="ltr"
        required
        className="min-w-0 dark:[color-scheme:dark]"
        defaultValue={initial}
        onChange={(event) =>
          change(event.target.value ? new Date(event.target.value) : undefined)
        }
      />
    </label>
  );
}
type Option = { id: string; name: string; detail?: string };
export function TaskLookup({
  label,
  placeholder,
  value,
  options,
  change,
  clearable,
  error,
}: {
  label: string;
  placeholder: string;
  value?: string;
  options: Option[];
  change: (id: string) => void;
  clearable?: boolean;
  error?: boolean;
}) {
  const { t, locale } = useLanguage();
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const selected = options.find((o) => o.id === value);
  const display =
    clearable && value === "none"
      ? t("QueueUnspecified")
      : selected?.name || placeholder;
  const visible = options.filter((o) =>
    [o.name, o.detail].some((s) =>
      s?.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  function choose(id: string) {
    change(id);
    setOpen(false);
  }
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <span>{label}</span>
      <Popover
        modal
        open={open}
        onOpenChange={(next) => {
          setQuery("");
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-label={label + " · " + (display)}
            aria-invalid={error}
            className="w-full min-w-0 justify-between bg-background px-3 font-normal"
          >
            <span className="truncate">{display}</span>
            <ChevronDown className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          dir={locale === "ar" ? "rtl" : "ltr"}
          aria-label={label}
          className="max-h-[min(19rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] overflow-auto rounded-xl p-2"
        >
          <Input
            aria-label={t("QueueLookup")}
            placeholder={t("QueueLookup")}
            value={query}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (visible[0]) choose(visible[0].id);
              }
            }}
            onChange={(e) => setQuery(e.target.value)}
          />
          {clearable && (
            <button
              type="button"
              className="w-full border-b p-2 text-start text-sm text-muted-foreground hover:bg-muted"
              onClick={() => choose("none")}
            >
              {t("QueueUnspecified")}
            </button>
          )}
          {visible.map((o) => (
            <button
              type="button"
              className="flex min-h-10 w-full items-center justify-between rounded-lg p-2 text-start text-sm hover:bg-muted"
              key={o.id}
              onClick={() => choose(o.id)}
            >
              <span>
                {o.name}
                {o.detail && (
                  <bdi className="block text-xs text-muted-foreground">
                    {o.detail}
                  </bdi>
                )}
              </span>
              {value === o.id && <Check size={16} />}
            </button>
          ))}
          {!visible.length && (
            <p role="status" className="p-3 text-sm">
              {t("QueueNoMatch")}
            </p>
          )}
        </PopoverContent>
      </Popover>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {t("QueueRequired")}
        </span>
      )}
    </div>
  );
}
