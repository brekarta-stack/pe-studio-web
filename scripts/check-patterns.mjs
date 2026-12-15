import { chromium } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import assert from "node:assert/strict";

// Local integration only. Never run through the production download quota.
const origin = "http://127.0.0.1:" + Number(process.argv[2] || 3765);
const full = process.argv[3] === "104";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  for (const width of [1380, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(10000);
    await page.route("**/api/track", (route) => route.fulfill({ status: 204 }));
    await page.goto(origin + "/download");
    const cards = page.locator(".pl-grid button");
    assert.equal(await cards.count(), full ? 104 : 77);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    const search = page.getByRole("searchbox");
    for (const [group, name, count] of [["동물", "여우", 30], ["탈것", "소방차", 17]]) {
      await page.locator(".pl-tabs button").filter({ hasText: group }).click();
      assert.equal(await cards.count(), count);
      await search.fill(name);
      assert.equal(await cards.count(), 1);
      await search.fill("");
    }
    await page.locator(".pl-tabs button").first().click();
    if (width === 390) {
      await search.fill(full ? "하치와레" : "토끼");
      await cards.first().click();
      if (full) await page.getByText("무지 보기", { exact: true }).click();
    } else {
      await page.getByLabel("티라노사우루스 도안 종류").selectOption("duplex");
    }
    const count = width === 1380 ? 9 : full ? 5 : 3;
    await page.getByRole("button", { name: "전개도 인쇄" }).click();
    await page.locator(".pl-preview .pl-primary:enabled").waitFor();
    await page.getByRole("button", { name: "다음 쪽" }).click();
    const pdf = await PDFDocument.load(
      await page.pdf({ preferCSSPageSize: true }),
    );
    assert.equal(pdf.getPageCount(), count);
    for (const sheet of pdf.getPages()) {
      assert.ok(
        Math.abs(sheet.getWidth() - 595) < 1 &&
          Math.abs(sheet.getHeight() - 842) < 1,
      );
    }
    await page.keyboard.press("Escape");
    for (const name of [
      "전개도 PDF",
      "조립 설명서",
      ...(width === 390 && full ? ["표정 도안 PDF"] : []),
    ]) {
      const [d] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name }).click(),
      ]);
      assert.equal(await d.failure(), null);
      assert.ok(d.suggestedFilename().endsWith(".pdf"));
    }
    if (width === 390) await page.keyboard.press("Escape");
    await search.fill("모형없음");
    await page.getByText("전체 도안 보기").click();
    assert.equal(await cards.count(), full ? 104 : 77);
    for (const path of [
      "foo/print.pdf",
      "car/face.pdf",
      ...(!full ? ["mario/model.webp", "pikachu/print.pdf"] : []),
    ]) {
      assert.equal(
        (await page.request.get(origin + "/api/patterns/" + path)).status(),
        404,
      );
    }
    await page.close();
  }
} finally {
  await browser.close();
}
