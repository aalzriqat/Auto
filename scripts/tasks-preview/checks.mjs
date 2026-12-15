import { chromium } from "playwright";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const root = "C:/tmp/tasks-hillclimb",
  url = pathToFileURL(root + "/site-after/index.html").href;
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
    dialog = p.getByRole("dialog").first(),
    rows = main.locator("[data-task]"),
    row = main.locator('[data-task="t0"]');
  const button = (el, name) =>
    el.getByRole("button", { name, exact: typeof name === "string" });
  const go = async (
    state = "list",
    role = "OWNER",
    lang = "en",
    theme = "light",
  ) => {
    await p.goto(url + "?" + new URLSearchParams({ state, role, lang, theme }));
    await main.waitFor();
  };
  const calls = () => p.evaluate(() => window.calls ?? []);
  const menu = async (name) => {
    await button(row, /More actions/).click();
    await p.getByRole("menuitem", { name }).click();
    await dialog.waitFor();
  };
  const close = async () => {
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  };
  const shot = async (name) => {
    await dialog.waitFor();
    await p.screenshot({
      path: root + "/" + name + ".png",
      animations: "disabled",
    });
  };
  const send = async (method, args) => {
    const n = (await calls()).length;
    await dialog.locator("button[type=submit]").click();
    await p.waitForFunction((n) => window.calls?.length === n + 1, n);
    assert.deepEqual((await calls()).at(-1), ["tasks:" + method, args]);
    await dialog.waitFor({ state: "hidden" });
  };
  const orgId = "sample",
    ids = { orgId, taskId: "t0" };
  await go();
  await row.waitFor();
  assert.equal(await rows.count(), 9);
  assert.equal(await rows.first().getAttribute("data-task"), "t1");
  await main.getByRole("heading", { name: /Overdue.*2/ }).waitFor();
  await button(main, /Due today/).click();
  assert.equal(await main.getByLabel("Task view").inputValue(), "Today");
  assert.equal(await rows.count(), 4);
  await main.getByLabel("Task view").selectOption("Late");
  assert.equal(
    await button(main, /Overdue/).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await button(main, /Due today/).getAttribute("aria-pressed"),
    "false",
  );
  assert.equal(await rows.count(), 2);
  await main.getByLabel("Task view").selectOption("All");
  assert.equal(await rows.count(), 11);
  assert.equal(await main.getByLabel("Sort tasks").isVisible(), false);
  await button(main, "Filters").click();
  await main.getByLabel("Sort tasks").selectOption("priority-desc");
  assert.match(await button(main, /Filters/).innerText(), /1/);
  assert.match(await rows.first().innerText(), /High/);
  assert.equal(await main.getByRole("heading", { name: /Overdue/ }).count(), 0);
  await main
    .getByRole("combobox", { name: "Priority", exact: true })
    .selectOption("LOW");
  assert.equal(await rows.count(), 3);
  await main.locator("select").nth(1).selectOption("u1");
  assert.equal(await rows.count(), 2);
  await button(main, /Filters/).click();
  assert.equal(await button(main, /Remove filter/).count(), 3);
  await button(main, /Remove filter.*Omar Hasan/).click();
  assert.equal(await rows.count(), 3);
  await button(main, /Remove filter.*Low/).click();
  assert.equal(await rows.count(), 11);
  await button(main, /Remove filter.*High priority first/).click();
  assert.equal(await button(main, /Remove filter/).count(), 0);
  await main.getByRole("searchbox").fill("Kareem");
  assert.equal(await rows.count(), 2);
  await p.emulateMedia({ media: "print" });
  await p.evaluate(() => {
    window.print = () => {
      const list = document.querySelector("#tasks-print");
      window.printed = list.innerText;
      window.printLayout = [
        list.offsetHeight > 0,
        document.querySelector("main").offsetHeight === 0,
      ];
    };
  });
  await button(main, "Print list").click();
  await p.waitForFunction(() => window.printed);
  assert.deepEqual(await p.evaluate(() => window.printLayout), [true, true]);
  await p.emulateMedia({ media: "screen" });
  assert.match(await p.evaluate(() => window.printed), /Kareem/);
  assert.doesNotMatch(await p.evaluate(() => window.printed), /Noor/);
  await button(main, "Clear filters").click();
  await button(row, /Complete/).click();
  const feedback = p
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Confirm test drive" });
  await button(feedback, "Undo").click();
  await p.waitForFunction(() => window.calls.length === 2);
  await button(main.locator('[data-task="t7"]'), /Reopen/).click();
  assert.deepEqual(await calls(), [
    ["tasks:update", { ...ids, status: "COMPLETED" }],
    ["tasks:update", { ...ids, status: "PENDING" }],
    ["tasks:update", { orgId, taskId: "t7", status: "PENDING" }],
  ]);
  assert.match(await button(row, /Call.*Kareem Haddad/).innerText(), /Call/);
  await button(main, /Email.*Tala Hussein/)
    .first()
    .click();
  await dialog.locator('a[href^="mailto:"]').waitFor();
  await close();
  await button(row, /Kareem Haddad/).click();
  await shot("customer");
  assert.equal(
    await dialog.locator('a[href^="tel:"]').getAttribute("href"),
    "tel:+962790000000",
  );
  assert.equal(
    await dialog.locator('a[href^="mailto:"]').getAttribute("href"),
    "mailto:customer0@example.org",
  );
  await close();
  await button(row, /Task History/).click();
  await shot("history");
  assert.match(await dialog.innerText(), /Customer requested/);
  await close();
  const dueDate = await p.evaluate(() => new Date().setHours(14, 15, 0, 0));
  async function choose(label, value) {
    await p.getByRole("combobox", { name: label, exact: true }).click();
    await p.getByRole("option", { name: value, exact: true }).click();
  }
  async function setDue() {
    await button(dialog, /Due Date & Time/).click();
    await choose("Hour", "14");
    await choose("Minute", "15");
    await button(p, "Done").click();
    await button(dialog, /14:15/).waitFor();
  }
  assert.equal(
    (await button(row, /Reschedule/).innerText()).trim(),
    "Reschedule",
  );
  await button(row, /Reschedule/).click();
  await shot("move");
  await setDue();
  await dialog.locator("textarea").fill("  Later  ");
  await send("update", { ...ids, dueDate, statusNote: "Later" });
  await menu("Cancel Task");
  await dialog.locator("textarea").fill("  duplicate ");
  await send("update", {
    ...ids,
    status: "CANCELLED",
    statusNote: "duplicate",
  });
  await menu("Delete Task");
  await shot("delete");
  assert.match(await dialog.innerText(), /cannot be undone/);
  assert.match(await dialog.innerText(), /Confirm test drive/);
  assert.equal((await calls()).length, 5);
  await close();
  await menu("Delete Task");
  await send("softDelete", ids);
  await button(row, /Edit Task/).click();
  await shot("edit");
  await dialog.getByRole("combobox", { name: /Status/ }).waitFor();
  await setDue();
  for (const name of [/Related Customer/, /Related Vehicle/]) {
    await button(dialog, name).click();
    await button(p, "Not set").click();
  }
  await choose("Priority", "Not set");
  await choose("Preferred Communication", "Not set");
  await send("update", {
    ...ids,
    title: "Confirm test drive",
    description: "Toyota Camry · 2024",
    assignedTo: "u0",
    customerId: null,
    vehicleId: null,
    communicationMethod: undefined,
    priority: undefined,
    dueDate,
    status: "PENDING",
  });
  await button(main, "Schedule Task").click();
  assert.equal(
    await dialog.getByRole("combobox", { name: /Status/ }).count(),
    0,
  );
  await dialog.getByText("Pending", { exact: true }).waitFor();
  await dialog.locator("input[name=title]").fill("Visit");
  await setDue();
  await send("create", {
    orgId,
    title: "Visit",
    description: "",
    assignedTo: "u0",
    customerId: undefined,
    vehicleId: undefined,
    communicationMethod: undefined,
    priority: undefined,
    dueDate,
    status: "PENDING",
  });
  await button(main, "Schedule Task").click();
  await dialog.locator("input[name=title]").fill("Confirm booking");
  await setDue();
  await choose("Priority", "High");
  await choose("Preferred Communication", "Phone");
  for (const [label, query] of [
    [/Layan Khalil/, "Omar"],
    [/Related Customer/, "Noor"],
    [/Related Vehicle/, "Camry"],
  ]) {
    await button(dialog, label).click();
    const lookup = p.getByRole("dialog").last().getByRole("textbox");
    await lookup.fill(query);
    await lookup.press("Enter");
  }
  await send("create", {
    orgId,
    title: "Confirm booking",
    description: "",
    assignedTo: "u1",
    customerId: "c1",
    vehicleId: "v1",
    communicationMethod: "PHONE",
    priority: "HIGH",
    dueDate,
    status: "PENDING",
  });
  await go("list", "rep");
  await row.waitFor();
  assert.equal(await button(main, "Schedule Task").count(), 0);
  assert.equal(await button(row, /Complete|Reschedule|Kareem/).count(), 0);
  await button(row, /More actions/).click();
  assert.deepEqual(await p.getByRole("menuitem").allInnerTexts(), [
    "Task History",
  ]);
  await go("list", "LIMITED");
  await main.getByText("Access Not Allowed").waitFor();
  assert.equal(await rows.count(), 0);
  await go("pages");
  await button(main, "Load More").click();
  await row.waitFor();
  assert.equal(await p.evaluate(() => window.batch), 100);
  assert.equal(await rows.count(), 9);
  await go("pages");
  await main.getByRole("searchbox").fill("inspection");
  await main.getByText("Book workshop inspection").waitFor();
  await go("empty");
  await button(main.locator("header"), "Schedule Task").click();
  await dialog.waitFor();
  await close();
  await go("loading");
  await main.getByRole("status").waitFor();
  await go("error");
  await main.getByRole("alert").waitFor();
  assert.doesNotMatch(await main.innerText(), /Synthetic outage/);
  await go("failure");
  await button(row, /Complete/).click();
  await p.locator("[data-sonner-toast]").first().waitFor();
  assert.doesNotMatch(
    await p.locator("body").innerText(),
    /internal sample detail/,
  );
  for (const lang of ["en", "ar"])
    for (const width of [390, 1440]) {
      await p.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await go("list", "OWNER", lang, "dark");
      await row.waitFor();
      assert.equal(
        await main.evaluate((el) => getComputedStyle(el).direction),
        lang === "ar" ? "rtl" : "ltr",
      );
      assert.ok(
        await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (width === 1440) {
        const visible = await rows.evaluateAll(
          (items) =>
            items.filter(
              (el) => el.getBoundingClientRect().bottom <= innerHeight,
            ).length,
        );
        console.log(lang, "fully visible rows", visible);
        assert.ok(visible >= 6);
      }
      await button(row, /Kareem Haddad|كريم حداد/).click();
      await dialog.waitFor();
      assert.ok(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (lang === "ar" && width === 390) await shot("customer-ar");
      await close();
      if (lang === "ar" && width === 390) {
        await button(main, "جدولة مهمة").click();
        await button(dialog, /تاريخ ووقت الاستحقاق/).click();
        await button(p, "تم").waitFor();
        await p.screenshot({
          path: root + "/picker-ar.png",
          animations: "disabled",
        });
        await button(p, "تم").click();
        await button(p, "تم").waitFor({ state: "hidden" });
        await close();
      }
      await row.locator("button").last().focus();
      await p.keyboard.press("Enter");
      await p.getByRole("menuitem").first().waitFor();
      await p.keyboard.press("Escape");
    }
  assert.deepEqual(errors, []);
  console.log(
    "Verified task payloads, confirmations, role restrictions, contact links, search, pagination, sort, print, error handling, keyboard and RTL.",
  );
} finally {
  await browser.close();
}
