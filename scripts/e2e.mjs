// Opens the real page in headless Chrome. First the page plays the demo itself: 300.00, 400.00 in red, 300.00 in ink.
// Then the walk by hand: Replay, one row, 400.00 in red, fix, 300.00 in ink.
// Usage: node scripts/e2e.mjs [--claude]   (--claude also asks Claude for the rewrite; needs the key)
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const PORT = 3918;
const server = spawn("npx", ["next", "dev", "-p", String(PORT)], { stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} };
process.on("exit", stop);
let failed = false;
const expect = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${got}${ok ? "" : ` (wanted ${want})`}`);
};

try {
  const t0 = Date.now();
  for (;;) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {}
    if (Date.now() - t0 > 90000) throw new Error("the dev server did not start in 90 s");
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const posts = [];
  page.on("request", (r) => { if (r.method() !== "GET") posts.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`); });
  await page.goto(`http://localhost:${PORT}/`);
  mkdirSync("shots", { recursive: true });

  const labels = { "fan-out": "second shipment", "not-in-null": "NULL in NOT IN", "between-end": "midnight on end date" };
  const want = { "fan-out": ["300.00", "400.00", "300.00"], "not-in-null": ["1", "0", "1"], "between-end": ["300.00", "400.00", "300.00"] };
  for (const id of Object.keys(labels)) {
    // The page plays each sample's proof by itself: on a cold load for the first, on a tap for the others.
    if (id !== "fan-out") await page.click(`text=${labels[id]}`);
    const played = page.locator(`[data-check="${id}"][data-status="broken"]`);
    await played.locator(".fixed").waitFor({ timeout: 60000 });
    expect(`${id} played by the page`, (await Promise.all([".before", ".after", ".fixed"].map((c) => played.locator(c).textContent()))).join(" "), want[id].join(" "));
    if (id === "fan-out") await page.screenshot({ path: "shots/cold-load.png", fullPage: true });
    // Then the same proof by hand: Replay, add the row, run the fix.
    await page.click("#again");
    await page.click("#run");
    const card = page.locator(`[data-check="${id}"][data-status="broken"]`);
    await card.waitFor({ timeout: 60000 });
    expect(`${id} status`, await card.getAttribute("data-status"), "broken");
    expect(`${id} before`, await card.locator(".before").textContent(), want[id][0]);
    expect(`${id} after`, await card.locator(".after").textContent(), want[id][1]);
    console.log(`     red line: ${await card.locator(".line.red").textContent()}`);
    if (id === "fan-out") await page.screenshot({ path: "shots/red.png", fullPage: true });
    const useClaude = process.argv.includes("--claude");
    await card.locator(useClaude ? ".fix-claude" : ".fix-saved").first().click();
    await card.locator(".fixed, .note").first().waitFor({ timeout: 60000 });
    if (await card.locator(".fixed").count()) {
      expect(`${id} fixed`, await card.locator(".fixed").textContent(), want[id][2]);
      console.log(`     green line: ${await card.locator(".line.green").textContent()}`);
      if (useClaude) console.log(`     rewrite: ${(await card.locator("pre.sql").textContent()).replace(/\s+/g, " ")}`);
    } else {
      failed = true;
      console.log(`FAIL ${id} fix not shown: ${await card.locator(".note").textContent()}`);
    }
    if (id === "fan-out") await page.screenshot({ path: "shots/green.png", fullPage: true });
  }
  console.log(`requests that were not GET: ${posts.length}`);
  for (const p of posts) console.log(`  ${p.replace(/\s+/g, " ").slice(0, 300)}`);
  await browser.close();
} catch (err) {
  failed = true;
  console.log(`FAIL: ${err.message}`);
}
stop();
console.log(failed ? "E2E FAILED" : "E2E PASSED");
process.exit(failed ? 1 : 0);
