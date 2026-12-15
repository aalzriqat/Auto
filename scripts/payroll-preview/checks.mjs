import assert from "node:assert/strict";
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const url = pathToFileURL(
  resolve("C:/tmp/payroll-redesign/site-after/index.html"),
).href;
const browser = await chromium.launch();
try {
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const main = p.locator("main"),
    dialog = p.getByRole("dialog").last();
  const button = (el, name) =>
    el.getByRole("button", { name, exact: true }).first();
  const tab = (name) => main.getByRole("tab", { name, exact: true }).click();
  const calls = () => p.evaluate(() => window.previewCalls ?? []);
  async function go(state = "overview", role = "OWNER") {
    await p.goto(url + "?lang=en&state=" + state + "&role=" + role);
    await main.locator("h1").waitFor();
  }
  async function confirm(action, fn, args, abort = false) {
    const before = await calls();
    await (
      fn === "payRun"
        ? dialog.getByRole("button", { name: /^Record payment/ })
        : fn === "approveRun"
          ? dialog.getByRole("button", {
              name: new RegExp("^" + action + " 6,300 JOD for 6 employees"),
            })
          : button(dialog, action)
    ).click();
    await dialog.getByText("Confirm details").waitFor();
    if (fn === "payRun") {
      const payees = dialog.locator("[data-payees] li");
      assert.equal(await payees.count(), 6);
      assert.match(await payees.last().innerText(), /Khaled Murad[\s\S]*925/);
    }
    assert.deepEqual(await calls(), before);
    if (abort) {
      await button(dialog, "Go back").click();
      assert.deepEqual(await calls(), before);
      return;
    }
    await button(dialog, action).click();
    await p.waitForFunction(
      (n) => window.previewCalls?.length === n,
      before.length + 1,
    );
    const [name, payload] = (await calls()).at(-1);
    assert.equal(name, "payroll:" + fn);
    const { idempotencyKey, ...rest } = payload;
    assert.deepEqual(rest, { orgId: "sample", ...args });
    if (fn.endsWith("Advance")) assert.ok(idempotencyKey);
    else assert.equal(idempotencyKey, undefined);
    return idempotencyKey;
  }
  await go();
  await main.locator("[data-open-run]").click();
  const slips = dialog.locator("tbody tr:visible");
  assert.equal(await slips.count(), 2);
  assert.equal(
    await slips.nth(1).locator("td").nth(3).locator("bdi").innerText(),
    "0",
  );
  assert.ok(
    await slips
      .first()
      .locator("td")
      .last()
      .evaluate((el) => Number(getComputedStyle(el).fontWeight) >= 700),
  );
  await button(dialog, "Show all 6 payslips").click();
  assert.equal(await slips.count(), 6);
  await slips.last().scrollIntoViewIfNeeded();
  await button(dialog, "Show fewer payslips").click();
  await confirm("Approve", "approveRun", { runId: "r0" }, true);
  await confirm("Approve", "approveRun", { runId: "r0" });
  await confirm("Cancel run", "cancelRun", { runId: "r0" });
  await go("drift");
  await main.locator("[data-open-run]").click();
  await confirm("Re-approve", "approveRun", { runId: "r0" });
  await go("approved");
  await main.locator("[data-open-run]").click();
  assert.equal(await slips.count(), 6);
  assert.match(await slips.first().innerText(), /−100/);
  const icons = await slips
    .locator("[data-payslip]")
    .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().x));
  assert.equal(icons.length, 6);
  assert.equal(new Set(icons).size, 1);
  await button(dialog, "Show breakdown").click();
  await button(dialog, "Show net pay only").click();
  const record = dialog.getByRole("button", { name: /^Record payment/ });
  assert(await record.isDisabled());
  await dialog.locator("#payroll-paying-bank-r0").click();
  await p.getByRole("option").first().click();
  const pay = { runId: "r0", method: "BANK_TRANSFER", bankAccountId: "bank1" };
  assert.match(
    await record.innerText(),
    /6,300[\s\S]*6 employees[\s\S]*Arab Bank/,
  );
  await confirm("Record payment", "payRun", pay);
  await dialog.getByRole("status").first().waitFor();
  await confirm("Record payment", "payRun", pay);
  await go();
  await main.locator("[data-new-advance]").click();
  await dialog.locator("[aria-haspopup=listbox]").first().click();
  await p.getByRole("option").first().click();
  await dialog.getByText("Paid from cash on hand").waitFor();
  await dialog.getByText("100 JOD", { exact: true }).waitFor();
  await dialog.locator("input[type=number]").fill("175");
  const issue = {
    userId: "u0",
    bankAccountId: undefined,
    method: "CASH",
    amount: 175,
  };
  const key = await confirm("Record advance", "recordAdvance", issue);
  await dialog.getByRole("status").first().waitFor();
  assert(await dialog.locator("input[type=number]").isDisabled());
  await p.keyboard.press("Escape");
  await tab("Salaries");
  await main.locator("[data-new-advance]").click();
  assert.equal(await confirm("Record advance", "recordAdvance", issue), key);
  for (const partial of [false, true]) {
    await go();
    await tab("Advances");
    await button(main, "Record repayment").click();
    const input = dialog.locator("input[type=number]");
    await input.fill("0");
    await button(dialog, "Mark Recovered").click();
    await button(dialog, "Mark Recovered").click();
    await input.fill(partial ? "40" : "");
    assert.deepEqual(await calls(), []);
    const args = {
      advanceId: "a0",
      method: "CASH",
      bankAccountId: undefined,
      amount: partial ? 40 : undefined,
    };
    const recovery = await confirm("Mark Recovered", "recoverAdvance", args);
    await dialog.getByRole("status").first().waitFor();
    assert.equal(
      await confirm("Mark Recovered", "recoverAdvance", args),
      recovery,
    );
  }
  await go();
  await tab("Salaries");
  await button(main, "Edit salary").click();
  await main.locator("input[type=number]").fill("950");
  await button(main, "Save").click();
  assert.deepEqual((await calls())[0], [
    "payroll:setCompensation",
    { orgId: "sample", userId: "u0", monthlySalary: 950 },
  ]);
  await button(main, "New run").click();
  await dialog.getByRole("spinbutton").first().fill("11");
  await dialog.getByRole("spinbutton").last().fill("2026");
  await button(dialog, "Create Run").click();
  assert.deepEqual((await calls())[1], [
    "payroll:createRun",
    { orgId: "sample", periodYear: 2026, periodMonth: 11 },
  ]);
  for (const state of ["empty", "ready", "overview"]) {
    await go(state);
    assert.equal(
      await main.getByRole("button", { name: "New run", exact: true }).count(),
      1,
    );
    await button(main, "New run").click();
    await dialog.getByRole("spinbutton").first().waitFor();
  }
  await go("overview", "reader");
  assert.equal(await button(main, "New run").count(), 0);
  assert.equal(await main.locator("[data-new-advance]").count(), 0);
  await main.locator("[data-open-run]").click();
  assert.equal(
    await dialog.getByRole("button", { name: /^Approve/ }).count(),
    0,
  );
  await p.keyboard.press("Escape");
  await tab("Advances");
  assert.equal(await button(main, "Record repayment").count(), 0);
  await tab("Salaries");
  assert.equal(await button(main, "Edit salary").count(), 0);
  await tab("Held commissions");
  assert.equal(await main.getByRole("link").count(), 0);
  await go();
  const followUps = main.locator("[data-follow-ups] button");
  assert.deepEqual(
    await followUps.evaluateAll((rows) => rows.map((r) => r.disabled)),
    [false, false, false, true],
  );
  await main.getByRole("button", { name: /Awaiting approval.*1/ }).click();
  await dialog.locator("tbody").waitFor();
  await p.keyboard.press("Escape");
  await main.getByRole("button", { name: /Held commissions.*1/ }).click();
  await main.getByRole("link").waitFor();
  for (const lang of ["en", "ar"]) {
    await p.goto(url + "?lang=" + lang + "&theme=dark");
    const tabs = main.getByRole("tab");
    assert.equal(
      (await tabs.last().innerText()).trim(),
      lang === "ar" ? "العمولات المعلّقة" : "Held commissions",
    );
    await tabs.first().focus();
    await p.keyboard.press(lang === "ar" ? "ArrowLeft" : "ArrowRight");
    await p.waitForFunction(
      () =>
        document
          .querySelectorAll("main [role=tab]")[1]
          ?.getAttribute("aria-selected") === "true",
    );
    for (const i of [1, 2, 3]) {
      await tabs.nth(i).click();
      await main.getByRole("table").waitFor();
      assert(
        await main
          .getByRole("table")
          .evaluate((n) => n.scrollWidth <= n.parentElement.clientWidth + 1),
        lang + " table overflow " + i,
      );
    }
  }
  for (const width of [390, 1440]) {
    await p.setViewportSize({ width, height: 844 });
    await p.goto(url + "?lang=ar&state=draft");
    await main.locator("[data-open-run]").click();
    const signed = dialog
      .locator("tbody tr")
      .first()
      .locator("td")
      .nth(3)
      .locator("bdi.tabular-nums");
    assert.match(await signed.innerText(), /^−100/);
    assert.ok(
      await signed.evaluate((el) => {
        const text = el.querySelector("bdi").firstChild;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const minus = range.getBoundingClientRect();
        range.setStart(text, 1);
        range.setEnd(text, 4);
        const digits = range.getBoundingClientRect();
        return (
          minus.width > 0 &&
          minus.left < digits.left &&
          minus.top === digits.top
        );
      }),
      "minus precedes digits at " + width,
    );
  }
  await go("loading");
  await main.getByRole("status").first().waitFor();
  await p.goto(url + "?state=error");
  await main.getByRole("alert").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Verified seven mutation payloads against a read-only spy, confirmation, retries, partial/full recovery, roles, loading and query failure.",
  );
} finally {
  await browser.close();
}
