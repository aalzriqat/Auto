import { createRoot } from "react-dom/client";
import {
  LanguageProvider,
  useLanguage,
} from "@/components/providers/LanguageProvider";
import { Sidebar } from "@/components/layout/Sidebar";
import Dashboard from "@/app/(dashboard)/[orgId]/dashboard/page";
import { params } from "./sample";
import { Sun, Moon, Languages } from "lucide-react";
localStorage.setItem("autoflow-locale", params.get("lang") || "en");
const dark = params.get("theme") === "dark";
document.documentElement.classList.toggle("dark", dark);
function Shell() {
  const { locale, t } = useLanguage();
  function change(key, value) {
    params.set(key, value);
    location.search = params;
  }
  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-zinc-950/40">
      <Sidebar />
      <div className="min-w-0 flex-1">
        <header className="flex h-14 items-center gap-2 border-b bg-card px-3 md:h-16 md:px-6">
          <strong className="me-auto">
            {locale === "ar" ? "سيارات بلوم" : "Bloom Cars"}
          </strong>
          <button
            className="p-2"
            aria-label="Language"
            onClick={() => change("lang", locale === "en" ? "ar" : "en")}
          >
            <Languages size={20} />
          </button>
          <button
            className="p-2"
            aria-label="Theme"
            onClick={() => change("theme", dark ? "light" : "dark")}
          >
            {dark ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          <span className="rounded-full bg-indigo-100 p-2 text-sm font-bold text-indigo-900">
            LK
          </span>
        </header>
        <main className="p-3 sm:p-4 md:p-6 lg:p-8">
          <Dashboard />
        </main>
      </div>
      <dialog className="m-auto rounded-xl bg-card p-6 text-foreground backdrop:bg-black/50">
        <p>
          {locale === "ar"
            ? "وجهة الرابط في التطبيق"
            : "Destination in AutoFlow"}
        </p>
        <bdi className="block py-4" dir="ltr" />
        <form method="dialog">
          <button className="rounded-lg bg-primary px-4 py-2 text-white">
            {t("Close")}
          </button>
        </form>
      </dialog>
    </div>
  );
}
createRoot(document.getElementById("root")).render(
  <LanguageProvider>
    <Shell />
  </LanguageProvider>,
);
