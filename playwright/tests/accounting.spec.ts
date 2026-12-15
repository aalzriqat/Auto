import { test, expect, type Browser } from "@playwright/test";
import { newContainedContext } from "../containedContext";
import { gotoOrgRoute, APPROVER_AUTH_FILE, resolveOrgId, authenticatedConvexClient } from "../utils";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { assertStillPending, pickSeededDraft } from "../legacyDraftScope";

/**
 * SCRUM-1057 part 3 (owner ruling c26401): manual journals are available as soon as they are released, with no month-close
 * condition and no date floor, and two different people prepare and approve. The pilot switch (SCRUM-795) is gone. This spec
 * proves the available state on a REAL backend:
 *   (i)  the UI shows no "turned off" notice and "New manual journal" is enabled;
 *   (ii) in the seeded lane, the preparer of the legacy pending draft cannot approve it (the backend refuses with the
 *        two-person text and the draft stays pending), their own Approve is disabled, and a DIFFERENT person sees Approve
 *        and Reject both enabled for it.
 *
 * The legacy pending draft is seeded by the E2E bootstrap
 * (convex/e2eBootstrap.ts, seedLegacyManualJournalDraft) ONLY when the bootstrap
 * runs with E2E_SEED_LEGACY_MANUAL_JOURNAL=1, and that is requested ONLY by
 * trusted-main-e2e.yml (scripts/legacyManualJournalSeedScope.test.ts pins it).
 * Why nowhere else:
 *   - browser-attack-swarm.yml runs TRUSTED MAIN's bootstrap script against the
 *     CANDIDATE backend. After merge, a seed request would reach un-rebased PR
 *     backends whose args validator does not know the field and reject it,
 *     failing the bootstrap for every other lane; before merge, main's script
 *     cannot seed at all. Script and backend are the same version only in
 *     trusted-main-e2e (main push, main's backend, its own preview).
 *   - The accounting rehearsal preview must stay UNSEEDED: a pending manual
 *     draft blocks the period-close checklist, which would turn its case P1
 *     (close the only open period) UNPROVEN.
 * So the real-backend two-person proof is its own test, REGISTERED ONLY where the
 * flag is "1" (a missing draft FAILS there). In every other lane (candidate
 * swarm, PR lanes) it is not registered: not run, not skipped, NOT CLAIMED, and
 * those lanes prove only the UI state. In trusted-main E2E a dropped flag cannot
 * go green: scripts/assertApproveDoorRan.mjs reads the Playwright JSON report and
 * requires exactly one passed two-person test.
 * The refusal is sent as the preparer seat (the draft's creator). The approver seat
 * is only looked at, never clicked, so the seeded draft stays pending for the next
 * run and no journal is posted into the QA organization.
 *
 * Not run, not claimed: posting a journal from the screen and reversing it. A replay
 * through the form needs a design that cannot write to a promoted production
 * deployment; the posting and reversal rules are proven by the backend tests
 * (convex/manualJournalUnrestricted.scrum1057.test.ts and the suites beside it).
 */
const SAME_PERSON_REFUSAL = /reviewer cannot be the same as the poster/i;
const LEGACY_MEMO = "E2E legacy pending draft (SCRUM-795)";
const LEGACY_SEEDED = process.env.E2E_SEED_LEGACY_MANUAL_JOURNAL === "1";

function refusalText(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "string") return data;
  if (data && typeof data === "object" && "message" in data) return String((data as { message: unknown }).message);
  return String((error as Error | null)?.message ?? "");
}

type Pending = Array<{
  _id: Id<"manualJournalDrafts">;
  memo: string;
  createdBy: Id<"users">;
  orgId: Id<"organizations">;
}>;

async function proveTwoPersonRule(
  browser: Browser,
  creatorClient: Awaited<ReturnType<typeof authenticatedConvexClient>>,
  orgId: Id<"organizations">
): Promise<void> {
  // (ii-a) the preparer cannot approve their own draft: refused by the backend, nothing written.
  const pending = (await creatorClient.query(api.financialAudit.listPendingManualJournals, { orgId })) as Pending;
  const seeded = pickSeededDraft(pending, LEGACY_MEMO, orgId);
  if (!seeded) {
    throw new Error(
      "fixture missing: e2e bootstrap did not seed the SCRUM-795 legacy draft (run the bootstrap with E2E_SEED_LEGACY_MANUAL_JOURNAL=1)"
    );
  }
  const creatorMe = (await creatorClient.query(api.users.getMe, {})) as { _id: Id<"users"> };
  expect(creatorMe._id, "this seat must be the draft's preparer").toBe(seeded.createdBy);
  const approveError = await creatorClient
    .mutation(api.financialAudit.approveManualJournal, { orgId, draftId: seeded._id })
    .then(
      () => undefined,
      (e: unknown) => e
    );
  expect(approveError, "approving your own draft must be refused").toBeDefined();
  expect(refusalText(approveError)).toMatch(SAME_PERSON_REFUSAL);
  // The refusal text is asserted above; this read-back proves only that the seeded
  // draft is still pending in this org (it does not inspect the journal tables).
  const after = (await creatorClient.query(api.financialAudit.listPendingManualJournals, { orgId })) as Pending;
  assertStillPending(after, seeded._id, orgId);

  // (ii-b) a DIFFERENT person (the approver seat) sees Approve and Reject enabled. Looked at, not clicked.
  const approverContext = await newContainedContext(browser, { storageState: APPROVER_AUTH_FILE });
  try {
    const approverPage = await approverContext.newPage();
    await gotoOrgRoute(approverPage, "accounting");
    const approverClient = await authenticatedConvexClient(approverPage);
    const approverMe = (await approverClient.query(api.users.getMe, {})) as { _id: Id<"users"> };
    expect(approverMe._id, "the approver must be a different user from the draft's creator").not.toBe(seeded.createdBy);
    await approverPage.getByRole("tab", { name: /journal/i }).first().click();
    await approverPage.getByRole("tab", { name: /manual journal/i }).first().click();
    const card = approverPage.locator(`[data-testid='manual-journal-draft-card'][data-memo='${LEGACY_MEMO}']`);
    await expect(card).toBeVisible();
    await expect(card.getByTestId("reject-draft-btn")).toBeEnabled();
    await expect(card.getByTestId("approve-draft-btn")).toBeEnabled();
  } finally {
    await approverContext.close();
  }
}

test.describe("accounting workspace", () => {
  test("manual journals are available: no pilot notice, New manual journal enabled", async ({ page }) => {
    await gotoOrgRoute(page, "accounting");

    await expect(page.getByRole("tab", { name: /overview/i }).first()).toBeVisible();

    await page.getByRole("tab", { name: /journal/i }).first().click();
    await expect(page).toHaveURL(/section=journal/);
    const manualTab = page.getByRole("tab", { name: /manual journal/i }).first();
    await expect(manualTab).toBeVisible();
    await manualTab.click();

    // (i) UI as the preparer: no "turned off" notice, New enabled, and the preparer's own Approve disabled (two people).
    await expect(page.getByTestId("manual-journals-pilot-off-notice")).toHaveCount(0);
    await expect(page.getByTestId("new-manual-journal-btn")).toBeEnabled();

    // SCRUM-1057 part 4 (D8), read-only replay on the real backend: the new journal form has no pre-filled accounting date
    // and no cap at today, and the reversal requests awaiting approval are listed (no write: nothing is submitted).
    await expect(page.getByTestId("manual-journal-reversals-section")).toBeVisible();
    await page.getByTestId("new-manual-journal-btn").click();
    const dateInput = page.getByTestId("manual-journal-accounting-date");
    await expect(dateInput).toBeVisible();
    await expect(dateInput).toHaveValue("");
    await expect(dateInput).not.toHaveAttribute("max", /.*/);
    await page.keyboard.press("Escape");
    await expect(dateInput).toHaveCount(0);
    if (LEGACY_SEEDED) {
      const card = page.locator(`[data-testid='manual-journal-draft-card'][data-memo='${LEGACY_MEMO}']`);
      await expect(card).toBeVisible();
      await expect(card.getByTestId("approve-draft-btn")).toBeDisabled();
    }

    // The rest of the accounting workspace still navigates.
    await page.getByRole("tab", { name: /receivables|claims/i }).first().click();
    await expect(page).toHaveURL(/section=receivables/);

    await page.getByRole("tab", { name: /cash|bank/i }).first().click();
    await expect(page).toHaveURL(/section=cash/);

    await page.getByRole("tab", { name: /settings|setup/i }).first().click();
    await expect(page).toHaveURL(/section=settings/);

    await expect(
      page.getByRole("heading", { name: /chart of accounts|accounting/i }).first()
    ).toBeVisible();
  });
});

// The two-person proof exists ONLY in a lane that seeds the legacy draft. In
// every other lane this test is not registered, so it is neither run, skipped
// nor claimed. Where the flag is "1" a missing draft FAILS.
if (LEGACY_SEEDED) {
  test.describe("accounting workspace: legacy manual-journal draft (seeded lane only)", () => {
    test("approve of the seeded legacy draft is refused to its preparer and enabled for a different person", async ({
      page,
      browser,
    }) => {
      await gotoOrgRoute(page, "accounting");
      const orgId = (await resolveOrgId(page)) as Id<"organizations">;
      const creatorClient = await authenticatedConvexClient(page);
      await proveTwoPersonRule(browser, creatorClient, orgId);
    });
  });
}
