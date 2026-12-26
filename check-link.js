const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
async function check() {
  const url = new URL(process.argv[2] || "http://localhost:3000");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const response = await page.goto(url.href);
    assert.ok(response.ok());
    await page.waitForSelector(".num", { timeout: 10000 });
    const seq = await page.evaluate(
      () => JSON.parse(localStorage.balls).at(-1).seq,
    );
    await page.waitForFunction(
      (n) => JSON.parse(localStorage.balls).at(-1).seq > n,
      seq,
      { timeout: 8000 },
    );
    assert.deepEqual(
      await (
        await context.request.get(new URL("/api/health", url).href)
      ).json(),
      { status: "ok" },
    );
    console.log(
      "Fresh Chrome context passed",
      url.origin,
      "scoreboard, live update and health",
    );
  } finally {
    await browser.close();
  }
}
check();
