const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const child = require("node:child_process").spawn(
  process.execPath,
  ["server.js"],
  { env: { ...process.env, DB: ":memory:", PORT: "3198", AI_KEY: "" } },
);
child.stdout.once("data", async () => {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      viewport: { width: 375, height: 800 },
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => {
      console.error(e);
      process.exitCode = 1;
    });
    await page.goto("http://localhost:3198");
    await page.waitForSelector(".num");
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await page.click("#auth");
    await page.click("#toggle");
    await page.fill("#nickname", "Fan");
    await page.fill("#email", "fan@test.com");
    await page.fill("#password", "password1");
    await page.click("#submit");
    await page.waitForSelector("dialog", { state: "hidden" });
    await page.fill("#ask input", "Who is the top scorer?");
    await page.click("#ask button");
    await page.waitForSelector('#answer:text("runs")');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.context().setOffline(true);
    await page.reload();
    await page.click("text=Scorecard");
    await page.waitForSelector("#card .row");
    console.log("Mobile, desktop, signup, ask and offline scorecard passed");
  } finally {
    await browser?.close();
    child.kill();
  }
});
