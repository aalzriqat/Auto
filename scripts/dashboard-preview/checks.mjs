import assert from "node:assert/strict";

// Browser replays for the web dashboard. These exercise rendering and subscription
// choices against fixtures. They cannot certify server authorization or amounts.
export async function verifyDashboard(page, url) {
  page.setDefaultTimeout(4000);
  const main = page.locator("main");
  const open = async (query) => {
    await page.goto(url + "?" + query);
    await page
      .locator(
        "html[lang=" + (query.includes("lang=ar") ? "ar" : "en") + "] main",
      )
      .waitFor();
  };
  for (const lang of ["en", "ar"]) {
    await open("lang=" + lang);
    const select = main.getByRole("combobox");
    for (const [period, amount] of [
      ["DAY", "24,000"],
      ["YEAR", "1,320,000"],
      ["ALL_TIME", "1,450,000"],
      ["MONTH", "322,000"],
    ]) {
      await select.selectOption(period);
      await main.getByText(amount, { exact: false }).first().waitFor();
    }
    await main.locator("section").first().getByRole("button").click();
    assert.equal(await main.locator("tbody tr").count(), 16);
    await main.locator("summary").press("Enter");
    await main
      .getByText(lang === "ar" ? "البنك العربي" : "Arab Bank", { exact: false })
      .first()
      .waitFor();
    const link = main.locator('a[href$="/vehicles"]').first();
    await link.click();
    await page.getByRole("dialog").getByText("/sample/vehicles").waitFor();
    await page.keyboard.press("Escape");
    for (const state of [
      "loading",
      "empty",
      "missing",
      "partial",
      "cap",
      "error",
    ]) {
      await open("lang=" + lang + "&state=" + state);
      if (state === "error") {
        await main.getByRole("alert").waitFor();
        assert.doesNotMatch(await main.innerText(), /Sample outage/);
        await main.getByRole("button").click();
        await main.getByRole("alert").waitFor();
      } else {
        await main.locator("h1").waitFor();
        if (state === "loading")
          await main.getByRole("status").first().waitFor();
        if (state === "empty")
          await main
            .getByText(
              lang === "ar" ? "لا يوجد عملاء نشطون" : "No active leads",
            )
            .waitFor();
        if (state === "partial")
          assert.match(await main.innerText(), /322,000[^\n]+\+/);
        if (state === "cap" || state === "missing") {
          assert.doesNotMatch(await main.innerText(), /322,000/);
          assert.match(await main.innerText(), /Unavailable|غير متاح/);
          assert.equal(await main.locator(".recharts-wrapper").count(), 0);
        }
      }
      assert(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        state,
      );
    }
  }
  const reads = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("mark")
        .map((mark) => mark.name)
        .filter((name) =>
          /^(dashboard|dashboardLiquidity|vehicles|leads):/.test(name),
        ),
    );
  await open("role=REPORTS");
  await main.getByText("Vehicles Sold").waitFor();
  assert.deepEqual([...new Set(await reads())], ["dashboard:stats"]);
  assert.doesNotMatch(await main.innerText(), /JOD|322,000/);
  await open("role=MANAGER");
  await main
    .locator("dt")
    .filter({ hasText: "Gross transaction value" })
    .waitFor();
  assert.equal(await main.locator("summary").count(), 1);
  assert.equal(await main.locator('a[href*="bank-transfers"]').count(), 0);
  assert((await reads()).includes("dashboard:todayForRole"));
  await open("role=LIMITED");
  await main.getByText("Active Leads", { exact: false }).waitFor();
  assert.equal(
    await main.locator("summary,select,a:not([href$='/leads'])").count(),
    0,
  );
  assert.deepEqual([...new Set(await reads())], ["dashboard:stats"]);
  for (const [role, target] of [
    ["SALES", "sales"],
    ["SALESPERSON", "sales"],
    ["RECEPTION", "leads"],
    ["ACCOUNTANT", "accounting"],
    ["SENIOR_ACCOUNTANT", "accounting"],
  ]) {
    await open("role=" + role);
    await page
      .getByRole("dialog")
      .getByText("/sample/" + target)
      .waitFor();
    assert.equal(await main.locator("section").count(), 0);
    assert.deepEqual(await reads(), []);
  }
  console.log(
    "Verified sample periods, tables, accounts, destinations, exceptional states, manager, restricted role and five redirects.",
  );
}
