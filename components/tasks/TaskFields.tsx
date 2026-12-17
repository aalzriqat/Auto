"use client";
import { DateTimePicker } from "@/components/ui/datetime-picker";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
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
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <span>{t("DueDateTime")} *</span>
      <DateTimePicker value={value} onChange={change} />
    </div>
  );
}
export function TaskChoice({
  label,
  value,
  change,
  options,
}: {
  label: string;
  value?: string;
  change: (value: string) => void;
  options: [string, string][];
}) {
  const { locale } = useLanguage();
  return (
    <div className="grid min-w-0 gap-2">
      <span>{label}</span>
      <Select
        dir={locale === "ar" ? "rtl" : "ltr"}
        value={value}
        onValueChange={change}
      >
        <SelectTrigger aria-label={label} className="bg-background font-normal">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([id, name]) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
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
            aria-label={label + " · " + display}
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
