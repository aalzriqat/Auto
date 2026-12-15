import assert from "node:assert/strict";
import { writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export async function capture(page, url, out, { blind, baseline }) {
  const manifest = [];
  for (const [device, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ]) {
    const viewport = { width, height };
    await page.setViewportSize(viewport);
    for (const language of ["en", "ar"])
      for (const theme of ["light", "dark"]) {
        const key = [device, language, theme].join("-");
        const paired =
          (language === "en" && theme === "light") ||
          (language === "ar" && theme === "dark");
        await page.mouse.move(width - 1, height - 1);
        await page.goto(url + "?lang=" + language + "&theme=" + theme);
        await page
          .locator('html[lang="' + language + '"] main section')
          .first()
          .waitFor({ timeout: 5000 });
        await page.evaluate(() => document.fonts.ready);
        assert(
          await page.evaluate(
            (font) =>
              getComputedStyle(document.body).fontFamily.startsWith(font) &&
              [...document.fonts].some(
                (face) => face.family === font && face.status === "loaded",
              ),
            language === "ar" ? "Cairo" : "Inter",
          ),
          "App font unavailable",
        );
        await page.waitForTimeout(baseline ? 2000 : 300);
        if (!baseline) {
          assert(
            await page.evaluate(() => document.body.scrollWidth <= innerWidth),
            key,
          );
          if (device === "desktop") {
            assert(
              await page
                .locator("aside nav button[aria-expanded]")
                .evaluate((node) => {
                  const rect = node.getBoundingClientRect();
                  const scroller = node
                    .closest("nav")
                    .parentElement.getBoundingClientRect();
                  return (
                    rect.top >= scroller.top && rect.bottom <= scroller.bottom
                  );
                }),
              "Settings clipped: " + key,
            );
          }
          const balances = page.locator(
            "main bdi[dir=ltr].whitespace-nowrap:visible",
          );
          assert.equal(await balances.count(), 3);
          assert(
            (await balances.allTextContents()).some((text) =>
              text.includes("107,101.000"),
            ),
          );
          assert(
            await balances.evaluateAll((nodes) =>
              nodes.every((node) => node.scrollWidth <= node.clientWidth),
            ),
            key,
          );
        }
        const save = async (state, shows) => {
          const file = key + (state === "top" ? "" : "-" + state) + ".png";
          await page.screenshot({
            path: join(out, file),
            fullPage: state === "full",
            animations: "disabled",
          });
          manifest.push({ file, state, language, theme, viewport, shows });
        };
        await save("top", "Dashboard");
        if (!blind || paired) await save("full", "Full dashboard");
        if (blind && paired && device === "phone") {
          const trigger = page
            .locator('header button[aria-haspopup="dialog"]')
            .first();
          await trigger.click();
          const drawer = page
            .getByRole("dialog")
            .filter({ has: page.getByRole("navigation") });
          await drawer.waitFor({ timeout: 4000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(550);
          if (!baseline) {
            const box = await drawer.boundingBox();
            assert(
              box &&
                Math.abs(
                  language === "ar" ? width - box.x - box.width : box.x,
                ) < 1,
              key,
            );
            assert.equal(
              await drawer.locator('nav [aria-current="page"]').count(),
              1,
            );
          }
          await save("nav", "Navigation open");
          await page.keyboard.press("Escape");
          await drawer.waitFor({ state: "hidden", timeout: 3000 });
          assert(
            await trigger.evaluate((node) => node === document.activeElement),
          );
        }
        console.log(key);
      }
  }
  if (blind) {
    assert.equal(manifest.length, 14);
    writeFileSync(
      join(out, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    assert.deepEqual(
      readdirSync(out).sort(),
      [...manifest.map((m) => m.file), "manifest.json"].sort(),
    );
  }
}
