// Evidence-only renderer: python -m pip install --target C:/tmp/payroll-redesign/pdf-tools pypdfium2 pillow
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { buildPreview } from "../dashboard-preview/build.mjs";

const root = resolve("C:/tmp/payroll-redesign"),
  output = join(root, "payslip"),
  assets = join(root, "site-payslip");
mkdirSync(output, { recursive: true });
await buildPreview({
  assets,
  pinned: false,
  directory: "scripts/payroll-preview",
});
const url = pathToFileURL(join(assets, "index.html")).href;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sheet = page.locator(".payslip-page");
  const action = page.locator(".payslip-toolbar button");
  async function open(
    state,
    lang = "en",
    slip = "normal",
    role = "OWNER",
    id = "p0",
  ) {
    await page.goto(
      url +
        "?lang=" +
        lang +
        "&state=" +
        state +
        "&slip=" +
        slip +
        "&role=" +
        role,
    );
    if (role === "LIMITED") {
      await page
        .locator("main")
        .getByText("Access Not Allowed", { exact: true })
        .waitFor();
      assert.equal(
        await page.locator("main tbody,[data-payslip],[data-open-run]").count(),
        0,
      );
      return;
    }
    await page.locator("main tbody tr button").first().click();
    await page.locator('[data-payslip="' + id + '"]').click();
    await action.waitFor();
  }
  async function pdf(name, count) {
    await sheet.first().waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        Array.from(document.querySelectorAll(".payslip-page img"), (i) =>
          i.decode(),
        ),
      );
    });
    const bytes = await page.pdf({
      preferCSSPageSize: true,
      format: "A4",
      printBackground: true,
      path: name ? join(output, name + ".pdf") : undefined,
    });
    execFileSync(
      "python",
      [
        "-c",
        `
import sys,pypdfium2 as pdf
doc=pdf.PdfDocument(sys.stdin.buffer.read())
assert len(doc)==int(sys.argv[1]),len(doc)
for n in range(len(doc)):
 p=doc[n]
 w,h=p.get_size()
 assert abs(w-595)<2 and abs(h-842)<2,(w,h)
 glyphs=p.get_textpage()
 text=glyphs.get_text_bounded()
 assert "j97k2gp4" not in text and text.count("ev3mf5ys")==1 and "2026-12" in text,text
 if n==0:
  # Inspect actual glyph boxes, independent of PDF text extraction direction.
  chars=[glyphs.get_text_range(i,1) for i in range(glyphs.count_chars())]
  sign=chars.index("−")
  assert "".join(chars[sign+1:sign+4])=="100"
  boxes=[glyphs.get_charbox(i) for i in range(sign,sign+4)]
  assert all(a[0]<b[0] for a,b in zip(boxes,boxes[1:])),boxes
  assert max(b[1] for b in boxes)<min(b[3] for b in boxes),boxes
 assert "Print all" not in text and "6,300" not in text
 if len(doc)>1:
  names=["Layan Khalil","Omar Hasan","Samar Ali","Yazan Omar","Noor Khatib","Khaled Murad"]
  assert [name for name in names if name in text]==[names[n]],text
 if sys.argv[2]: p.render(scale=1.5).to_pil().save(sys.argv[2])
`,
        String(count),
        name ? join(output, name + ".png") : "",
      ],
      {
        input: bytes,
        env: { ...process.env, PYTHONPATH: join(root, "pdf-tools") },
      },
    );
  }
  for (const lang of ["en", "ar"])
    for (const state of ["draft", "approved", "paid"]) {
      await open(state, lang);
      const ar = lang === "ar",
        paid = state === "paid";
      assert.equal(
        await sheet.evaluate((el) => getComputedStyle(el).direction),
        ar ? "rtl" : "ltr",
      );
      const text = await sheet.innerText();
      assert.deepEqual(
        await sheet.locator("bdi.tabular-nums").allTextContents(),
        ["1,200", "350", "0", "1,550", "−100", "0", "1,450"].map(
          (value) => value + "\u00a0" + (ar ? "د.أ" : "JOD"),
        ),
      );
      assert.ok(
        text.includes(
          ar
            ? { draft: "مسودة", approved: "معتمدة", paid: "مدفوعة" }[state]
            : { draft: "Draft", approved: "Approved", paid: "Paid" }[state],
        ),
      );
      for (const value of [
        ar ? "ليان خليل" : "Layan Khalil",
        ar ? "مندوب مبيعات" : "Sales representative",
        ar ? "شركة بلوم لتجارة السيارات" : "Bloom Automotive Trading LLC",
      ])
        assert.ok(text.includes(value), value + " in " + text);
      assert.equal(text.includes(ar ? "غير مدفوعة" : "NOT PAID"), !paid);
      for (const value of [
        ar ? "البنك العربي" : "Arab Bank",
        ar ? "حوالة بنكية" : "Bank Transfer",
        "31",
      ])
        assert.equal(text.includes(value), paid);
      await pdf(state + "-" + lang, 1);
    }
  await open("approved", "en", "normal", "OWNER", "all");
  assert.equal(await sheet.count(), 6);
  await pdf(null, 6);
  await open("draft", "en", "normal", "OWNER", "p1");
  assert.match(await sheet.innerText(), /Omar Hasan/);
  assert.doesNotMatch(await sheet.innerText(), /Layan Khalil/);
  await open("draft", "en", "probe");
  for (const v of ["891.234", "1.234", "−2.345", "1,450"])
    assert.ok((await sheet.innerText()).includes(v));
  await page.evaluate(() => {
    window.print = () => {
      throw Error("private failure");
    };
  });
  await action.click();
  assert.match(
    await page.locator(".payslip-toolbar [role=alert]").innerText(),
    /^Could not prepare/,
  );
  await open("draft", "en", "normal", "LIMITED");
  for (const invalid of ["foreign", "outsider", "wrong-run"]) {
    await open("draft", "en", invalid);
    assert.equal(await sheet.count(), 0);
    assert.ok(await action.isDisabled());
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await open("paid", "ar", "normal", "reader");
  assert.doesNotMatch(await sheet.innerText(), /البنك العربي/);
  assert.ok(await action.isEnabled());
  assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  console.log(
    "Verified A4 PDFs, print all, reported figures, RTL, failures, permissions and run isolation.",
  );
} finally {
  await browser.close();
}
