function formatters(locale: string) {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    numberingSystem: "latn",
  };
  return {
    date: new Intl.DateTimeFormat(locale, options),
    time: new Intl.DateTimeFormat(locale, {
      ...options,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
  };
}
const english = formatters("en-GB");
const arabic = formatters("ar-JO");
export function leadDate(
  ts: number | null | undefined,
  locale: string,
  time = false,
) {
  if (ts == null || !Number.isFinite(ts)) return "—";
  return (locale === "ar" ? arabic : english)[time ? "time" : "date"].format(
    ts,
  );
}
