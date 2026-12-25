// Opens the real page in headless Chrome. First the cut that plays by itself on load: both windows fill with real answers.
// Then it walks each sample by hand: the counter reads the real answer,
// one row is added (a cut on door 1), the counter moves and the sign says why, the switch runs the saved fix
// and the second window holds the old answer. Reduced motion is on, so the scene stands still and works by tap.
// Then a pasted query goes through the desk, and CSV files go through "Your own tables". No request other than GET is expected.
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
  const posts = [], asked = [];
  page.on("request", (r) => { if (/^https?:/.test(r.url())) asked.push(new URL(r.url()).host); });
  page.on("request", (r) => { if (r.method() !== "GET") posts.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`); });
  page.on("pageerror", (e) => { failed = true; console.log(`FAIL page error: ${e.message}`); });
  await page.goto(`${BASE}/`);
  mkdirSync("shots", { recursive: true });
  const win = (name) => page.getAttribute(`.win[data-window="${name}"]`, "data-value");
  const useClaude = process.argv.includes("--claude");
  // A door sends the page gliding to the top. A press during that lands on one place and lets go on another, so wait for it to rest.
  const still = () => page.evaluate(() => new Promise((done) => { let y = scrollY, n = 0; const f = () => { n = scrollY === y ? n + 1 : 0; y = scrollY; n > 12 ? done() : requestAnimationFrame(f); }; requestAnimationFrame(f); }));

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
    await still();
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

  // Your own tables: files dropped on the page, a query, a verdict, a refusal, and the limits.
  await page.click("#own-open");
  await page.locator("#own").waitFor({ timeout: 60000 });
  const says = async (wait = 60000) => { await page.locator("#own-says").waitFor({ timeout: wait }); return page.textContent("#own-says"); };
  const three = async () => (await page.locator(".trio b").allTextContents()).join(" / ");
  const ask = async (q) => { await page.fill("#own-q", q); await page.click("#own-check"); return says(); };
  const clearTables = async () => { while (await page.locator(".mine .link").count()) { const n = await page.locator(".mine .link").count(); await page.locator(".mine .link").first().click(); await page.waitForFunction((k) => document.querySelectorAll(".mine .link").length < k, n); } };
  await page.evaluate(async () => {
    const box = new DataTransfer();
    for (const n of ["invoices.csv", "payments.csv"]) box.items.add(new File([await (await fetch(document.querySelector(`#own a[href*="${n}"]`).href)).text()], n, { type: "text/csv" }));
    for (const type of ["dragover", "drop"]) document.querySelector(".drop").dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: box }));
  });
  await page.locator(".mine li").nth(2).waitFor({ timeout: 60000 });
  expect("own tables, the join it worked out", await page.locator(".mine li").nth(2).textContent(), "payments.invoice_id matches invoices.invoice_id. One invoice can have several payments.");
  await page.click("#own-check");
  expect("own tables, a real double count", await says(), "Invoice 103 has 3 payments, so its 2,600.00 was counted 3 times.");
  expect("own tables, as written / one more row / once each", await three(), "11,860.00 / 14,460.00 / 5,680.00");
  await page.locator("#own").screenshot({ path: "shots/own-tables.png" });
  await page.selectOption("#own select", "each");
  await page.waitForFunction(() => document.querySelector("#own-says")?.textContent.startsWith("Nothing"), null, { timeout: 60000 });
  expect("own tables, after the visitor changes the guess", await page.locator('[data-own="fan-out"] span').textContent(), "You said billed counts once per payment. It does.");
  expect("own tables, a correct query", await ask("SELECT SUM(amount) AS billed FROM invoices i WHERE EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.invoice_id)"), "Nothing is miscounted in these files.");
  expect("own tables, one it will not judge", await ask("SELECT i.customer, COUNT(*) AS n FROM invoices i JOIN payments p USING (invoice_id) GROUP BY 1"), "I can't check this one, because n counts the joined rows, and I can't tell whether you meant invoices or payments. Pick one below.");
  await page.fill("#own-q", "SELECT SUM(amount) FROM orders");
  await page.click("#own-check");
  expect("own tables, a sample table is not visible", await page.locator(".own-error").textContent(), "There is no table called orders here. Yours are invoices, payments.");
  // Pasted text, with a quote, a comma, a blank and a header with a space.
  await clearTables();
  await page.click(".paste-csv summary");
  await page.fill("#own-name", "Ship Log");
  await page.fill("#own-text", 'Ship ID,note,Total Due\n1,"left, then ""back""","$1,000.50"\n2,,20\n');
  await page.click(".paste-csv .link");
  await page.locator(".mine li").first().waitFor({ timeout: 60000 });
  await ask('SELECT SUM("Total Due") AS due FROM ship_log');
  expect("a pasted CSV with a spaced header", await page.locator(".verdict > .small").first().textContent(), "The answer is 1,020.50.");
  // What it turns down.
  await page.setInputFiles("#own-files", [{ name: "big.csv", mimeType: "text/csv", buffer: Buffer.alloc(11 * 1024 * 1024, "a,b\n") }, { name: "book.xlsx.csv", mimeType: "text/csv", buffer: Buffer.from("PK\u0003\u0004rest") }]);
  await page.locator(".own-error").nth(1).waitFor({ timeout: 60000 });
  expect("files it turns down", (await page.locator(".own-error").allTextContents()).join(" "), "big.csv is 11.0 MB. The limit is 10 MB a file. book.xlsx.csv is not a CSV file. Save the sheet as CSV first.");
  const tiny = (n) => ({ name: `t${n}.csv`, mimeType: "text/csv", buffer: Buffer.from("a\n1\n") });
  await page.setInputFiles("#own-files", [1, 2, 3, 4].map(tiny));
  await page.locator(".own-error").waitFor({ timeout: 60000 });
  expect("a fifth table", await page.locator(".own-error").textContent(), "That makes 5 tables. The limit is 4, so nothing was added.");
  // A 5 MB file.
  await clearTables();
  const orders = ["order_id,customer,amount"], boxes = ["box_id,order_id,carrier,remarks"];
  for (let i = 1; i <= 40000; i++) orders.push(`${i},"Customer ${i % 900}, Inc","${(1000 + (i % 50)).toLocaleString("en-US")}.25"`);
  for (let i = 1; i <= 60000; i++) boxes.push(`${i},${i <= 40000 ? i : i - 40000},${i % 2 ? "UPS" : "DHL"},"left at the dock, bay ${i % 12}, ""fragile"", signed for by the night shift, checked twice"`);
  const heavy = Buffer.from(boxes.join("\n"));
  const t1 = Date.now();
  await page.setInputFiles("#own-files", [{ name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from(orders.join("\n")) }, { name: "boxes.csv", mimeType: "text/csv", buffer: heavy }]);
  await page.locator(".mine li").nth(2).waitFor({ timeout: 60000 });
  const t2 = Date.now();
  expect("a 5 MB file", await ask("SELECT SUM(o.amount) AS revenue FROM orders o JOIN boxes b ON b.order_id = o.order_id"), "Order 1 has 2 boxes, so its 1,001.25 was counted twice.");
  console.log(`     ${(heavy.length / 1048576).toFixed(1)} MB and ${(orders.length + boxes.length - 2).toLocaleString("en-US")} rows: read in ${t2 - t1} ms, checked in ${Date.now() - t2} ms`);
  // The sample dock still works after all that.
  await page.locator(".door").nth(0).click();
  await page.waitForSelector('main[data-stage="ready"]', { timeout: 60000 });
  await still();
  await page.click("#run", { force: true });
  await page.locator(".line.red").waitFor({ timeout: 60000 });
  expect("the samples after your own tables", `${await win("written")}/${await win("fixed")}`, "400/300");
  const hosts = [...new Set(asked)].filter((h) => h !== new URL(BASE).host);
  expect("hosts asked, other than this site", hosts.join(", "), "");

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
