import { createRoot } from "react-dom/client";
import {
  LanguageProvider,
  useLanguage,
} from "@/components/providers/LanguageProvider";
import { Sidebar } from "@/components/layout/Sidebar";
import Dashboard from "@/app/(dashboard)/[orgId]/dashboard/page";
import { params } from "./sample";
import { TopNav } from "@/components/layout/TopNav";
localStorage.setItem("autoflow-locale", params.get("lang") || "en");
const dark = params.get("theme") === "dark";
document.documentElement.classList.toggle("dark", dark);
function Shell() {
  const { locale, t } = useLanguage();
  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-zinc-950/40">
      <div className="sticky top-0 hidden h-screen shrink-0 md:flex">
        <Sidebar />
      </div>
      <div className="min-w-0 flex-1">
        <TopNav />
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
