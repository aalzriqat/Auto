/**
 * The reviewed postimages.
 *
 * ⚠️ These are computed from the approved files themselves. Do not copy them
 * from a report, a Jira comment or a chat message — a truncated or restated
 * digest pins nothing.
 */
// For past renewals, see docs/architecture/protected-source-pin-renewal-history.md.
export const PINS = [
  {
    file: "convex/applications.ts",
    bytes: 22868,
    sha256: "01954d695d552ad4a3f5efa60187c9614f9d20ab1caa834f979d9f73da1840ae",
  },
  {
    file: "convex/domains/deal/applicationReads.ts",
    bytes: 13798,
    sha256: "fac1c6b1edb802db510c8226ec828737bda7e479343c8421a4f34b74860b947b",
  },
  {
    file: "convex/domains/deal/applicationStatus.ts",
    bytes: 16741,
    sha256: "cff90bdfb6ae4af37fbfa3c07abf57c2c79d88a2ef7743b4c499f11b88025a44",
  },
  {
    file: "convex/domains/deal/cancellation.ts",
    bytes: 13434,
    sha256: "e59ecc0544a5cd36b2d622913ea0c98122c94389efec41bbb352958c2eebb706",
  },
  {
    file: "convex/domains/deal/cancellationTeardown.ts",
    bytes: 18121,
    sha256: "fbdb32492ef9cce41974f2a0af68d7db0880a9d0f80246bb047fcdeaed53007f",
  },
  {
    file: "convex/domains/deal/closingReadiness.ts",
    bytes: 9710,
    sha256: "4693b7dbe010986f663a776c4f5485222bf20d37559842521a5a81db052cbe0c",
  },
  {
    file: "convex/domains/deal/cockpitMoney.ts",
    bytes: 23826,
    sha256: "83e24248fc545e782aa7e7771868a6db499d018f156d2e95824e031e07880575",
  },
  {
    file: "convex/domains/deal/cockpitProjection.ts",
    bytes: 22232,
    sha256: "a42263eeb2139fa7e6e472982ee4c1b8fd07e7dc0eb513082af3064eb9c2e3dd",
  },
  {
    file: "convex/domains/deal/cockpitSettlement.ts",
    bytes: 18993,
    sha256: "f36c40b67fed7eb26c1f736971a1ef4d294118259a1a618c7196a726e8f5836c",
  },
  {
    file: "convex/domains/deal/cockpitWorkflow.ts",
    bytes: 7551,
    sha256: "715fff85bf9dd70a7f7bc27e922ec8af4d573810f4cf730eb134846c17986c4c",
  },
  {
    file: "convex/domains/deal/dealDeposits.ts",
    bytes: 1854,
    sha256: "c3a3cd3bf5892124b22cc7985fc882c0edd466932c3767e5308e57e43e63ec1d",
  },
  {
    file: "convex/domains/deal/expectedPayment.ts",
    bytes: 14527,
    sha256: "788e05741ff68c8088e914e46e04e91539984c16d1777ad3f0ff9241c8f9e557",
  },
  {
    file: "convex/domains/deal/finalizationPosting.ts",
    bytes: 9194,
    sha256: "57cb151478c4a4a9640f512e72bf1d791e98adfe7a85e130d3bfc5a167fcd19b",
  },
  {
    file: "convex/domains/deal/finalizeDeal.ts",
    bytes: 24092,
    sha256: "c3062f56bbb082169efcdbeb44868324562f9793cda0b791377d2a90d7a1ce0c",
  },
  {
    file: "convex/domains/deal/financeReceipt.ts",
    bytes: 16885,
    sha256: "47b990fba7f2c4232d98c85c3686dbb2cabddaf18b4a802bfe1cc165fbe17cfd",
  },
  {
    file: "convex/domains/deal/financeReceivables.ts",
    bytes: 11069,
    sha256: "cd9b824cad98872bed00533b7a0a19f8814934dea98099ccf4f38926eb5421db",
  },
  {
    file: "convex/domains/deal/financeReturn.ts",
    bytes: 10358,
    sha256: "cd64ae0e101f52ac17ab62cc12aa0e7866e899fca90adf4dae5c84cc24593859",
  },
  {
    file: "convex/domains/deal/handover.ts",
    bytes: 14115,
    sha256: "20d1765f5fed2c524c45f3c4768503b737a85b8abaac27969a5b5e3535681df6",
  },
  {
    file: "convex/domains/deal/index.ts",
    bytes: 2452,
    sha256: "a5a3fde3de693253d4440490b768a7f50208522be8e9c183c89d5eebc2370045",
  },
  {
    file: "convex/domains/deal/quoteIntake.ts",
    bytes: 22369,
    sha256: "e0737063fa8ae5b10f612a5be1fd8c04360c034f7e179590693bdc072827c87f",
  },
  {
    file: "convex/domains/deal/settlementRouting.ts",
    bytes: 19053,
    sha256: "419e662110c264c5caea1e082a9791be6d0cd00ab8e9dc3754b6e938df05315f",
  },
  {
    file: "convex/domains/deal/supplierAdvice.ts",
    bytes: 26775,
    sha256: "02d9e2028b7173783177e7c69fe24c87447b4318a531a025d8446a3871b766d0",
  },
  {
    file: "convex/utils/receivableDocumentWriter.ts",
    bytes: 3609,
    sha256: "fc845a57d7c198565a7a2864a097dc914621e3ad93a1694a61c969d7251b2648",
  },
  {
    file: "convex/dealWorkspace.ts",
    bytes: 10142,
    sha256: "9b3110fb3e3d79b783c09acb18bd9c7b9fdc060edc0385b4561cc501324d4ce1",
  },
  {
    file: "convex/utils/dealSettlementFigures.ts",
    bytes: 18814,
    sha256: "02fc4aaa0ab2c6d134c962b0662e5553cfeb729ad83d1e7dc287761528abd11f",
  },
] as const;
