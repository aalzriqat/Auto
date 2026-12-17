"use client";

import * as React from "react";
import { ar, enGB } from "date-fns/locale";
import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "./select";
import { Calendar as CalendarIcon, Clock } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

interface DateTimePickerProps {
  value?: Date;
  onChange?: (date: Date) => void;
  className?: string;
}

export function DateTimePicker({
  value,
  onChange,
  className,
}: DateTimePickerProps) {
  const { t, locale } = useLanguage();
  const rtl = locale === "ar";
  const dir = rtl ? "rtl" : "ltr";
  const [open, setOpen] = React.useState(false);
  const [local, setLocal] = React.useState<Date>();
  const selected = value ?? local;
  const date =
    selected && Number.isFinite(selected.getTime()) ? selected : undefined;
  const display = date?.toLocaleDateString(rtl ? "ar-JO" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    numberingSystem: "latn",
  });
  const pad = (n: number) => String(n).padStart(2, "0");
  const hour = date?.getHours() ?? 9;
  const minute = date?.getMinutes() ?? 0;
  function apply(day: Date, h: number, m: number) {
    const next = new Date(day);
    next.setHours(h, m, 0, 0);
    setLocal(next);
    onChange?.(next);
  }
  function timeField(hours: boolean) {
    return (
      <Select
        dir={dir}
        value={pad(hours ? hour : minute)}
        onValueChange={(v) =>
          apply(date ?? new Date(), hours ? +v : hour, hours ? minute : +v)
        }
      >
        <SelectTrigger
          className="w-16"
          aria-label={t(hours ? "PickerHour" : "PickerMinute")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-52 min-w-16">
          {Array.from({ length: hours ? 24 : 60 }, (_, i) => (
            <SelectItem key={i} value={pad(i)}>
              {pad(i)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn("w-full justify-start font-normal", className)}
        >
          <CalendarIcon />
          <span className="sr-only">{t("DueDateTime")}</span>
          {date ? (
            <>
              {display} ·{" "}
              <bdi dir="ltr">
                {pad(hour)}:{pad(minute)}
              </bdi>
            </>
          ) : (
            t("DueDateTime")
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        dir={dir}
        aria-label={t("DueDateTime")}
        className="w-auto max-h-[var(--radix-popover-content-available-height)] overflow-auto p-0"
        align="center"
      >
        <Calendar
          mode="single"
          required
          dir={dir}
          locale={rtl ? ar : enGB}
          defaultMonth={date}
          selected={date}
          initialFocus
          labels={{
            labelPrevious: () => t("PickerPrev"),
            labelNext: () => t("PickerNext"),
          }}
          classNames={
            rtl
              ? {
                  nav_button_previous: "absolute right-1",
                  nav_button_next: "absolute left-1",
                }
              : {}
          }
          formatters={{
            formatWeekdayName: (day) =>
              day.toLocaleDateString(rtl ? "ar-JO" : "en-GB", {
                weekday: rtl ? "narrow" : "short",
              }),
            formatCaption: (month) =>
              month.toLocaleDateString(rtl ? "ar-JO" : "en-GB", {
                month: "long",
                year: "numeric",
                numberingSystem: "latn",
              }),
          }}
          onSelect={(day) => {
            if (day) apply(day, hour, minute);
          }}
        />
        <div className="flex items-center justify-between gap-2 border-t p-2">
          <Clock className="size-4 text-muted-foreground" />
          <div className="flex items-center gap-1" dir="ltr">
            {timeField(true)}:{timeField(false)}
          </div>
          <Button type="button" size="sm" onClick={() => setOpen(false)}>
            {t("PickerDone")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
