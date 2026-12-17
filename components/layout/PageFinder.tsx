import { useRef, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import type { NavItem } from "@/lib/navigation";

// Tatweel (U+0640) and the Arabic harakat U+064B to U+065F, listed one by one:
// a regex class holding combining marks is flagged (typescript:S5868).
const STRIPPED_MARKS = /\u0640|\u064b|\u064c|\u064d|\u064e|\u064f|\u0650|\u0651|\u0652|\u0653|\u0654|\u0655|\u0656|\u0657|\u0658|\u0659|\u065a|\u065b|\u065c|\u065d|\u065e|\u065f/g;

export const normalize = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(STRIPPED_MARKS, "");

function matches(items: NavItem[], term: string) {
  const exact: NavItem[] = [];
  const partial: NavItem[] = [];
  for (const item of items) {
    const key = item.name as TranslationKey;
    const labels = [dictionaries.en[key], dictionaries.ar[key]];
    if (item.name === "Billing")
      labels.push(
        dictionaries.en.BillingManagePlan,
        dictionaries.ar.BillingManagePlan,
      );
    const names = labels.filter(Boolean).map(normalize);
    if (names.includes(term)) exact.push(item);
    else if (names.some((name) => name.includes(term))) partial.push(item);
  }
  return [...exact, ...partial];
}

// Filter already-authorized links locally. Keep ordinary link semantics and tab order.
export function PageFinder({
  items,
  renderItem,
  children,
}: {
  items: NavItem[];
  renderItem: (item: NavItem, reset: () => void) => ReactNode;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  if (items.length < 2) return children;
  const term = normalize(query);
  const results = term ? matches(items, term) : [];
  const reset = () => setQuery("");
  function clear() {
    reset();
    field.current?.focus();
  }
  return (
    <>
      <div className="mb-3 flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 ps-3 text-slate-300 focus-within:ring-2 focus-within:ring-teal-200">
        <Search size={16} aria-hidden />
        <input
          ref={field}
          data-page-finder=""
          type="search"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("NavFindPage")}
          placeholder={t("NavFindPage")}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-base text-white outline-none placeholder:text-slate-300 md:text-sm [&::-webkit-search-cancel-button]:hidden"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && query) {
              e.preventDefault();
              clear();
            }
            if (e.key === "Enter" && results.length) {
              e.preventDefault();
              list.current?.querySelector("a")?.click();
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label={t("ClearSearch")}
            onClick={clear}
            className="grid size-11 place-items-center rounded-lg focus-visible:ring-2 focus-visible:ring-teal-200"
          >
            <X size={17} aria-hidden />
          </button>
        )}
      </div>
      <p
        role="status"
        className={
          term && !results.length ? "p-3 text-sm text-slate-200" : "sr-only"
        }
      >
        {term &&
          (results.length
            ? t("NavMatches") + " " + results.length
            : t("SearchNoResults"))}
      </p>
      {term ? (
        <ul ref={list} aria-label={t("NavMatches")}>
          {results.map((item) => renderItem(item, reset))}
        </ul>
      ) : (
        children
      )}
    </>
  );
}
