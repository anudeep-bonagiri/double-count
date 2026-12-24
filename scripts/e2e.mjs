// Opens the real page in headless Chrome. First the cut that plays by itself on load: both windows fill with real answers.
// Then it walks each sample by hand: the counter reads the real answer,
// one row is added (a cut on door 1), the counter moves and the sign says why, the switch runs the saved fix
// and the second window holds the old answer. Reduced motion is on, so the scene stands still and works by tap.
// Then a pasted query goes through the desk. No request other than GET is expected.
// Usage: node scripts/e2e.mjs [--claude]   (--claude also asks Claude for the rewrite; needs the key and costs a call)
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

// Next allows one dev server per folder. If one is already running, pass its address: E2E_URL=http://localhost:5533 node scripts/e2e.mjs
const PORT = 3918;
const BASE = process.env.E2E_URL ?? `http://localhost:${PORT}`;
const server = process.env.E2E_URL ? null : spawn("npm", ["run", "dev", "--", "-p", String(PORT)], { stdio: "ignore", detached: true });
const stop = () => { try { if (server) process.kill(-server.pid); } catch {} };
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
    try { if ((await fetch(`${BASE}/`)).ok) break; } catch {}
    if (Date.now() - t0 > 90000) throw new Error("the dev server did not start in 90 s");
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion: "reduce" });
  const posts = [];
  page.on("request", (r) => { if (r.method() !== "GET") posts.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`); });
  page.on("pageerror", (e) => { failed = true; console.log(`FAIL page error: ${e.message}`); });
  await page.goto(`${BASE}/`);
  mkdirSync("shots", { recursive: true });
  const win = (name) => page.getAttribute(`.win[data-window="${name}"]`, "data-value");
  const useClaude = process.argv.includes("--claude");

  const ids = ["fan-out", "not-in-null", "between-end"];
  const want = { "fan-out": ["300", "400", "300"], "not-in-null": ["1", "0", "1"], "between-end": ["300", "400", "300"] };
  const sheet = { "fan-out": ["300.00", "400.00", "300.00"], "not-in-null": ["1", "0", "1"], "between-end": ["300.00", "400.00", "300.00"] };
  // On load, with no click: the row goes in, the query and the saved fix rerun, and both windows show what came back.
  await page.locator(".line.red").waitFor({ timeout: 60000 });
  expect("on load, as written after the cut", await win("written"), "400");
  expect("on load, fixed under it", await win("fixed"), "300");
  expect("on load, sign", await page.locator(".line.red").textContent(), "Order 7 has 2 shipments, so its $100 was counted twice.");
  await page.screenshot({ path: "shots/on-load.png", fullPage: true });
  await page.click("#replay", { force: true });
  await page.locator(".line.red").waitFor({ timeout: 60000 });
  expect("after replay", `${await win("written")}/${await win("fixed")}`, "400/300");
  await page.click("#again");
  for (const id of ids) {
    if (id !== "fan-out") await page.locator(".door").nth(ids.indexOf(id)).click();
    await page.waitForSelector(`main[data-stage="ready"] .work[data-check="${id}"]`, { timeout: 60000 });
    await page.waitForSelector("#run, #cut", { timeout: 60000 });
    expect(`${id} as written`, await win("written"), want[id][0]);
    expect(`${id} fixed window is blank`, await win("fixed"), "");
    if (id === "fan-out") await page.screenshot({ path: "shots/cold-load.png", fullPage: true });
    await page.click("#run", { force: true });
    const card = page.locator(`[data-check="${id}"][data-status="broken"]`);
    await card.waitFor({ timeout: 60000 });
    await card.locator(".line.red").waitFor({ timeout: 60000 });
    expect(`${id} with one row added`, await win("written"), want[id][1]);
    expect(`${id} fixed window, filled by the same run`, await win("fixed"), want[id][2]);
    console.log(`     sign: ${await card.locator(".line.red").textContent()}`);
    if (id === "fan-out") await page.screenshot({ path: "shots/red.png", fullPage: true });
    await card.locator(useClaude ? "button.link.fix-claude" : ".knife.fix-saved").click();
    await page.locator(".line.green, .note").first().waitFor({ timeout: 60000 });
    if (await page.locator(".line.green").count()) {
      expect(`${id} fixed`, await win("fixed"), want[id][2]);
      expect(`${id} as written, beside it`, await win("written"), want[id][1]);
      console.log(`     back of the sign: ${await page.locator(".line.green").textContent()}`);
      if (useClaude) console.log(`     rewrite: ${(await page.locator("pre.sql").textContent()).replace(/\s+/g, " ")}`);
    } else {
      failed = true;
      console.log(`FAIL ${id} fix not shown: ${await page.locator(".note").first().textContent()}`);
    }
    expect(`${id} rows at the desk`, (await Promise.all([".before", ".after", ".fixed"].map((c) => page.locator(c).textContent()))).join(" "), sheet[id].join(" "));
    if (id === "fan-out") await page.screenshot({ path: "shots/green.png", fullPage: true });
    await page.click("#again");
    await page.waitForSelector('main[data-stage="ready"]');
    expect(`${id} after Start over`, `${await win("written")}/${await win("fixed")}`, `${want[id][0]}/`);
  }

  // The desk: a pasted query with no table names on its columns, checked on the sample tables.
  await page.locator(".door").nth(0).click();
  await page.fill("#q", "SELECT SUM(amount) FROM orders JOIN shipments ON order_id = orders.id");
  await page.click("#check");
  await page.locator(".line.red").waitFor({ timeout: 60000 });
  expect("pasted query, one row added", await win("written"), "400");
  expect("pasted query sign", await page.locator(".line.red").textContent(), "Order 7 has 2 shipments, so its $100 was counted twice.");
  expect("pasted query draws no cartons", String(await page.locator(".box").count()), "0");
  // COUNT(*) over the same join: read as a count of orders, so the second shipment moves it.
  await page.fill("#q", "SELECT COUNT(*) AS n FROM orders o JOIN shipments s ON s.order_id = o.id");
  await page.click("#check");
  await page.locator(".line.red").waitFor({ timeout: 60000 });
  expect("COUNT(*) over the join, one row added", await win("written"), "3");
  expect("COUNT(*) sign", await page.locator(".line.red").textContent(), "Order 7 has 2 shipments, so it was counted twice. That is right for shipments, wrong for orders.");
  // A query no check applies to must not read as a pass.
  await page.fill("#q", "SELECT MAX(amount) FROM orders");
  await page.click("#check");
  await page.locator(".line.quiet").waitFor({ timeout: 60000 });
  expect("no check applies", await page.locator(".line.quiet").textContent(), "None of the three checks applies to this query. See why at the desk below.");
  expect("table names by the paste box", await page.locator("#tables").textContent(), "Tables here: orders(id, customer, amount), shipments(id, order_id, carrier)");
  await page.fill("#q", "SELEC nope");
  await page.click("#check");
  await page.locator("#error").waitFor({ timeout: 60000 });
  console.log(`     error on the sign: ${await page.locator("#error").textContent()}`);

  console.log(`requests that were not GET: ${posts.length}`);
  if (posts.length && !useClaude) failed = true;
  for (const p of posts) console.log(`  ${p.replace(/\s+/g, " ").slice(0, 300)}`);
  await browser.close();
} catch (err) {
  failed = true;
  console.log(`FAIL: ${err.message}`);
}
stop();
console.log(failed ? "E2E FAILED" : "E2E PASSED");
process.exit(failed ? 1 : 0);
