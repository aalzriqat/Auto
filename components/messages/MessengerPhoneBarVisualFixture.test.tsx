/**
 * Phone chat bar over a non-inbox page, for the static visual gate
 * (`playwright/visual/messenger-phone-bar.visual.spec.ts`).
 *
 * Real FloatingMessenger (list, phone chat, collapsed resume bar), real
 * dictionaries and the dashboard layout's real <main> classes around a stand-in
 * page whose primary action sits at the very bottom. Only Convex and the
 * language/org shells are stubbed.
 *
 * Gated on `MESSENGER_BAR_VISUAL_FIXTURE=1`; writes into the directory named by
 * `MESSENGER_BAR_VISUAL_FIXTURE_DIR`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { dictionaries } from "@/lib/i18n/dictionaries";
import type { Id } from "@/convex/_generated/dataModel";

const stubs = vi.hoisted(() => ({ locale: "en" as "en" | "ar" }));

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => {
      const table = dictionaries[stubs.locale] as Record<string, string>;
      return table[key] || (dictionaries.en as Record<string, string>)[key] || key;
    },
    isRtl: stubs.locale === "ar",
    locale: stubs.locale,
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "users:getMe") return { _id: "me", name: "Dana Haddad" };
      if (name === "directMessages:listConversations")
        return [
          {
            _id: "c1", type: "DM", hasUnread: false, isMuted: false,
            lastMessageAt: Date.UTC(2026, 9, 12), lastMessageBody: "See you at the showroom",
            lastMessageSenderId: "u2",
            members: [{ _id: "me", name: "Dana Haddad" }, { _id: "u2", name: "Sam Khoury" }],
          },
        ];
      return undefined;
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
    useMutation: () => async () => null,
    useAction: () => async () => null,
  };
});

import { FloatingMessenger } from "@/components/messages/FloatingMessenger";
import { MessengerProvider, useMessenger } from "@/components/messages/MessengerContext";

const ENABLED = process.env.MESSENGER_BAR_VISUAL_FIXTURE === "1";
const DIR = process.env.MESSENGER_BAR_VISUAL_FIXTURE_DIR ?? "";

function OpenList() {
  const { toggleList } = useMessenger();
  useEffect(() => toggleList(), [toggleList]);
  return null;
}
/** The dashboard layout's shell: the same <main> classes, with the primary action last. */
function Page({ save }: { save: string }) {
  return (
    <div className="flex h-dvh">
      <main className="flex-1 overflow-y-auto p-3 sm:p-4 md:p-6 lg:p-8 relative pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-8">
        <div className="space-y-3">
          {Array.from({ length: 14 }, (_, i) => (
            <div key={i} className="h-16 rounded-xl border bg-card" />
          ))}
          <button type="button" data-testid="page-primary-action" className="h-11 w-full rounded-xl bg-primary px-4 text-primary-foreground">
            {save}
          </button>
        </div>
      </main>
    </div>
  );
}

afterEach(() => cleanup());

describe.skipIf(!ENABLED)("phone chat bar visual fixtures", () => {
  test.each(["en", "ar"] as const)("%s", (locale) => {
    stubs.locale = locale;
    mkdirSync(DIR, { recursive: true });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const t = dictionaries[locale] as Record<string, string>;
    render(
      <MessengerProvider>
        <OpenList />
        <Page save={t.Save} />
        <FloatingMessenger orgId={"org1" as Id<"organizations">} />
      </MessengerProvider>,
    );
    // Open the conversation on a phone, then collapse it to the resume bar.
    fireEvent.click(screen.getByText("Sam Khoury"));
    fireEvent.click(screen.getByRole("button", { name: t.ChatCollapse }));
    expect(screen.getByRole("button", { name: new RegExp(t.ChatResume) })).toBeTruthy();
    writeFileSync(resolve(DIR, `collapsed-${locale}.html`), document.body.innerHTML);
  });
});