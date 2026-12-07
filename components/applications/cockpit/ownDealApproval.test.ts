/**
 * SCRUM-455 PR 2, B1: the screen's copy of the server's self-approval rule (owner ruling c26609,
 * convex/domains/deal/applicationStatus.ts:342-346). `updateStatus(APPROVED)` refuses the deal's own salesperson unless
 * the caller is the system OWNER, not impersonated, and the deal's mode is exactly CASH. A mode-less deal reads as cash on
 * the rail but is NOT exempt: the server compares the mode to "CASH" itself.
 */
import { describe, expect, test } from "vitest";
import { selfApprovalRefused } from "./ownDealApproval";

const ownerOwnCash = { isOwnDeal: true, isOwner: true, impersonated: false, quoteMode: "CASH" } as const;

describe("selfApprovalRefused mirrors updateStatus(APPROVED) on the deal's own salesperson", () => {
  test("not the caller's own deal: nothing to refuse", () => {
    expect(selfApprovalRefused({ ...ownerOwnCash, isOwnDeal: false, isOwner: false, quoteMode: undefined })).toBe(false);
  });
  test("a genuine owner approves their own CASH deal", () => {
    expect(selfApprovalRefused(ownerOwnCash)).toBe(false);
  });
  test("a Manager (not the system owner) may not approve their own deal", () => {
    expect(selfApprovalRefused({ ...ownerOwnCash, isOwner: false })).toBe(true);
  });
  test("an owner's own deal with no recorded mode stays refused: the server requires CASH exactly", () => {
    expect(selfApprovalRefused({ ...ownerOwnCash, quoteMode: undefined })).toBe(true);
  });
  test("an owner's own financed deal stays refused", () => {
    expect(selfApprovalRefused({ ...ownerOwnCash, quoteMode: "CONFIGURED_FINANCE_COMPANY" })).toBe(true);
  });
  test("an impersonated owner session may not approve, nor one whose impersonation state is still loading", () => {
    expect(selfApprovalRefused({ ...ownerOwnCash, impersonated: true })).toBe(true);
    expect(selfApprovalRefused({ ...ownerOwnCash, impersonated: undefined })).toBe(true);
  });
});
