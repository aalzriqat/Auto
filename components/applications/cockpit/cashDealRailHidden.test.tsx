/**
 * SCRUM-1099 (decision SCRUM-1099#c26767): a CASH deal's stage rail leaves out the lender stages the server marked
 * NOT_APPLICABLE because the deal is cash (credit decision, appraisal, approved purchase amount, confirm finance company
 * payment). They are not relabelled and not drawn. A financed or lease rail is unchanged, its "Not needed" rows included.
 *
 * The rail is rendered from `buildDealCockpitStageView`, the same derivation the cockpit uses, so the step numbers, the
 * focus row's "step n of m" and the finished summary are all checked against what is actually drawn.
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { applyCashDealStages } from "@/convex/utils/dealStageFacts";
import { buildDealCockpitStageView } from "./dealCockpitStageView";
import { DealResponsiveStageRail } from "./DealStageRail";
import { CASH_RAIL_HIDDEN_STAGE_KEYS } from "./cashDealRail";
import type { DealCockpitData } from "./DealStagePresentation";

type Stage = { key: string; state: string; authority?: string; blocker?: string };

const LOCALES = {
  en: dictionaries.en as Record<string, string>,
  ar: dictionaries.ar as Record<string, string>,
} as const;
const LENDER_STAGES = ["CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE", "DISBURSEMENT"] as const;
const LENDER_LABEL_KEYS = ["StageCreditDecision", "StageAppraisal", "StageApprovedPurchase", "StageDisbursement"] as const;

afterEach(cleanup);

/** The financed-cockpit stage order the server emits (`DEAL_STAGE_ORDER`), with the states given. */
function stagesOf(states: Readonly<Record<string, string>>): Stage[] {
  return ["APPLICATION", "CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE", "DELIVERY_ACTIONS", "DISBURSEMENT", "HANDOVER", "SETTLEMENT"].map(
    (key) => ({ key, state: states[key] ?? "PENDING", authority: LENDER_STAGES.includes(key as never) ? "MIRROR" : "DEALER" }),
  );
}

const CASH_LIVE = stagesOf({
  APPLICATION: "COMPLETE",
  CREDIT_DECISION: "NOT_APPLICABLE",
  APPRAISAL: "NOT_APPLICABLE",
  APPROVED_PURCHASE: "NOT_APPLICABLE",
  DELIVERY_ACTIONS: "NOT_APPLICABLE",
  DISBURSEMENT: "NOT_APPLICABLE",
  HANDOVER: "CURRENT",
  SETTLEMENT: "PENDING",
});

function viewOf(stages: Stage[], t: (key: string) => string) {
  const deal = {
    stages,
    applicationId: "app_1",
    status: "APPROVED",
    documents: [],
  } as unknown as DealCockpitData;
  return buildDealCockpitStageView({
    deal,
    activeAppraisalProvider: null,
    requestedStageKey: null,
    closingReadiness: undefined,
    routeRecorded: undefined,
    workflowAction: undefined,
    t,
  });
}

function renderRail(stages: Stage[], t: (key: string) => string, { showCompleted = true } = {}) {
  const view = viewOf(stages, t);
  render(
    <DealResponsiveStageRail
      stages={view.railStages}
      liveKey={view.live?.key ?? null}
      viewedKey={null}
      allComplete={view.allComplete}
      showCompleted={showCompleted}
      railOpen
      onToggleRail={() => {}}
      onToggleCompleted={() => {}}
      onSelect={() => {}}
      t={t}
    />,
  );
  return view;
}

describe("a cash deal's rail draws only the steps that happen", () => {
  test("a cash rail with the four lender stages NOT_APPLICABLE renders none of them, in English and Arabic", () => {
    for (const [locale, dictionary] of Object.entries(LOCALES)) {
      const t = (key: string) => dictionary[key] ?? key;
      const view = renderRail(CASH_LIVE, t);
      const rail = screen.getByTestId("deal-stage-rail");
      for (const key of LENDER_STAGES) {
        expect(screen.queryByTestId(`deal-stage-node-${key}`), `${locale} ${key} node`).toBeNull();
      }
      // Absent from the accessibility tree, not merely painted away: no node is named by a lender stage.
      const names = within(rail).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? "");
      expect(names, locale).toHaveLength(4);
      for (const labelKey of LENDER_LABEL_KEYS) {
        expect(dictionary[labelKey], `${locale} ${labelKey}`).toBeTruthy();
        expect(names.some((name) => name.includes(dictionary[labelKey])), `${locale} ${labelKey} in a node name`).toBe(false);
        expect(rail.textContent ?? "", `${locale} ${labelKey} painted`).not.toContain(dictionary[labelKey]);
      }
      expect(view.railStages.map((stage) => stage.key)).toEqual(["APPLICATION", "DELIVERY_ACTIONS", "HANDOVER", "SETTLEMENT"]);
      // The live step's "step n of m" counts what the rail draws: Vehicle handover is step 3 of 4.
      expect([view.liveIndex + 1, view.stages.length]).toEqual([3, 4]);
      expect(screen.getByTestId("deal-mobile-step-position").querySelectorAll("bdi")[0]?.textContent).toBe("3");
      expect(screen.getByTestId("deal-mobile-step-position").querySelectorAll("bdi")[1]?.textContent).toBe("4");
      // A not-needed stage that is NOT a lender stage keeps its row (the deal owes no documents).
      expect(screen.getByTestId("deal-stage-node-DELIVERY_ACTIONS").getAttribute("aria-label")).toContain(dictionary.StageStateNotApplicable);
      cleanup();
    }
  });

  test("the finished summary of a cash rail does not count the hidden lender stages as not needed", () => {
    const en = LOCALES.en;
    const t = (key: string) => en[key] ?? key;
    // DELIVERY_ACTIONS not needed: three complete and ONE not needed, never five.
    const finished = stagesOf({
      APPLICATION: "COMPLETE",
      CREDIT_DECISION: "NOT_APPLICABLE",
      APPRAISAL: "NOT_APPLICABLE",
      APPROVED_PURCHASE: "NOT_APPLICABLE",
      DELIVERY_ACTIONS: "NOT_APPLICABLE",
      DISBURSEMENT: "NOT_APPLICABLE",
      HANDOVER: "COMPLETE",
      SETTLEMENT: "COMPLETE",
    });
    const view = renderRail(finished, t, { showCompleted: false });
    expect(view.allComplete).toBe(true);
    const bdis = Array.from(document.querySelectorAll("bdi[dir=ltr]")).map((node) => node.textContent);
    expect(bdis).toEqual(["3", "1"]);
    cleanup();
    // Every remaining step complete: the plain "All stages complete (4)" with its tick, no "not needed" at all.
    renderRail(
      finished.map((stage) => (stage.key === "DELIVERY_ACTIONS" ? { ...stage, state: "COMPLETE" } : stage)),
      t,
      { showCompleted: false },
    );
    expect(document.body.textContent).toContain(`${en.DealAllStagesComplete} (4)`);
    expect(document.body.textContent).not.toContain(en.DealStagesNotNeededCount);
    expect(document.querySelector("svg.lucide-check")).not.toBeNull();
  });

  test("a cash rail keeps a DISBURSEMENT the server kept on its financed rule (not NOT_APPLICABLE)", () => {
    const t = (key: string) => LOCALES.en[key] ?? key;
    const stages = CASH_LIVE.map((stage) => (stage.key === "DISBURSEMENT" ? { ...stage, state: "PENDING" } : stage));
    renderRail(stages, t);
    expect(screen.getByTestId("deal-stage-node-DISBURSEMENT")).toBeTruthy();
    expect(screen.queryByTestId("deal-stage-node-CREDIT_DECISION")).toBeNull();
  });
});

describe("the painted cash rail (bridge for playwright/visual/cash-deal-rail.visual.spec.ts)", () => {
  test.each(["en", "ar"] as const)("writes the %s cash rail for the visual gate", async (locale) => {
    const dictionary = LOCALES[locale];
    renderRail(CASH_LIVE, (key: string) => dictionary[key] ?? key);
    expect(within(screen.getByTestId("deal-stage-rail")).getAllByRole("button")).toHaveLength(4);
    const directory = process.env.CASH_RAIL_VISUAL_FIXTURE_DIR;
    if (directory) {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      mkdirSync(directory, { recursive: true });
      writeFileSync(resolve(directory, `cash-rail-${locale}.html`), document.body.innerHTML);
    }
  });
});

describe("control: a financed rail is unchanged", () => {
  test("a financed rail with a NOT_APPLICABLE stage still renders it exactly as today", () => {
    const en = LOCALES.en;
    const t = (key: string) => en[key] ?? key;
    const financed = stagesOf({
      APPLICATION: "COMPLETE",
      CREDIT_DECISION: "COMPLETE",
      APPRAISAL: "COMPLETE",
      APPROVED_PURCHASE: "COMPLETE",
      DELIVERY_ACTIONS: "NOT_APPLICABLE",
      DISBURSEMENT: "NOT_APPLICABLE",
      HANDOVER: "CURRENT",
      SETTLEMENT: "PENDING",
    });
    const view = renderRail(financed, t);
    // The same stage objects, in the display order (payment confirmation last), none dropped.
    expect(view.stages.map((stage) => stage.key)).toEqual([
      "APPLICATION", "CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE", "DELIVERY_ACTIONS", "HANDOVER", "SETTLEMENT", "DISBURSEMENT",
    ]);
    for (const stage of view.stages) expect(financed).toContain(stage);
    expect(within(screen.getByTestId("deal-stage-rail")).getAllByRole("button")).toHaveLength(8);
    expect(screen.getByTestId("deal-stage-node-DISBURSEMENT").getAttribute("aria-label")).toBe(
      `${en.StageDisbursement} · ${en.StageStateNotApplicable} · ${en.StageNotApplicableReasonDisbursement}`,
    );
    expect([view.liveIndex + 1, view.stages.length]).toEqual([6, 8]);
  });

  test("a stopped deal (CREDIT_DECISION STOPPED, nothing NOT_APPLICABLE) keeps every stage", () => {
    const t = (key: string) => LOCALES.en[key] ?? key;
    const stopped = stagesOf({ APPLICATION: "COMPLETE" }).map((stage) =>
      stage.key === "APPLICATION" ? stage : { ...stage, state: "STOPPED" },
    );
    expect(viewOf(stopped, t).railStages).toHaveLength(8);
  });
});

describe("the hidden set is the server's cash set", () => {
  test("CASH_RAIL_HIDDEN_STAGE_KEYS equals the stages applyCashDealStages marks NOT_APPLICABLE on a cash deal", () => {
    const complete: Record<string, boolean> = {};
    const notApplicable: Record<string, boolean> = {};
    applyCashDealStages({ cashDeal: true, financierLeg: "NONE", finalizedSaleId: undefined }, false, complete, notApplicable);
    const serverKeys = Object.keys(notApplicable).filter((key) => notApplicable[key]).sort();
    expect(serverKeys).toEqual([...LENDER_STAGES].sort());
    expect([...(CASH_RAIL_HIDDEN_STAGE_KEYS ?? [])].sort()).toEqual(serverKeys);
  });
});
