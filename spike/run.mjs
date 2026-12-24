// Spike: one real value back from each piece of tech the idea rests on.
// 1. DuckDB WASM in a real browser: 100 becomes 200, and the parser output names tables and the SUM column.
// 2. Every network request the page makes is listed, to show no rows leave it.
// 3. Claude answers one short prompt with the key from .env.local.
// Usage: npm run spike   (needs Google Chrome installed)
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const PORT = 3917;
let failed = false;
const fail = (msg) => { console.log(`FAIL: ${msg}`); failed = true; };

function keyFromEnv() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  try {
    const m = readFileSync(".env.local", "utf8").match(/^ANTHROPIC_API_KEY=(.+)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  } catch { return ""; }
}

const server = spawn("npx", ["next", "dev", "-p", String(PORT)], { stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} };
process.on("exit", stop);

try {
  const t0 = Date.now();
  for (;;) {
    try { if ((await fetch(`http://localhost:${PORT}/spike`)).ok) break; } catch {}
    if (Date.now() - t0 > 90000) throw new Error("the dev server did not start in 90 s");
    await new Promise((r) => setTimeout(r, 500));
  }

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  const requests = [];
  page.on("request", (r) => requests.push({ method: r.method(), url: r.url(), body: r.postData() ?? "" }));
  const t1 = Date.now();
  await page.goto(`http://localhost:${PORT}/spike`);
  await page.waitForFunction(() => document.querySelector("#result")?.textContent?.startsWith("{"), null, { timeout: 90000 });
  const out = JSON.parse(await page.textContent("#result"));
  const wallMs = Date.now() - t1;
  await page.waitForTimeout(1000);
  await browser.close();

  console.log("== DuckDB WASM in Chrome (headless) ==");
  if (out.error) fail(out.error);
  else {
    console.log(`DuckDB version:            ${out.version}`);
    console.log(`SUM with one shipment:     ${out.before}`);
    console.log(`SUM with two shipments:    ${out.after}`);
    console.log(`page open to first value:  ${wallMs} ms (engine start to first value ${out.firstValueMs} ms)`);
    console.log(`rerun after the insert:    ${out.rerunMs} ms`);
    if (out.before !== "100" || out.after !== "200") fail("expected 100 then 200");

    const ast = out.ast;
    const tables = [...ast.matchAll(/"table_name":"(\w+)"/g)].map((m) => m[1]);
    const sum = ast.match(/"function_name":"sum".*?"column_names":\[([^\]]*)\]/);
    console.log(`json_serialize_sql tables: ${tables.join(", ")}`);
    console.log(`json_serialize_sql SUM of: ${sum ? sum[1] : "not found"}`);
    if (!tables.includes("orders") || !tables.includes("shipments") || !sum?.[1].includes("amount"))
      fail("parser output does not name both tables and the SUM column");
  }

  console.log("== Network requests made by the page ==");
  const local = requests.filter((r) => r.url.startsWith(`http://localhost:${PORT}`));
  const outside = requests.filter((r) => !r.url.startsWith(`http://localhost:${PORT}`) && !r.url.startsWith("blob:") && !r.url.startsWith("data:"));
  const withBody = requests.filter((r) => r.body);
  console.log(`to this site:      ${local.length} (${local.filter((r) => r.method !== "GET").length} not GET)`);
  console.log(`to other hosts:    ${outside.length}`);
  for (const r of outside) console.log(`  ${r.method} ${r.url}`);
  console.log(`carrying a body:   ${withBody.length}`);
  if (withBody.length) fail("a request carried a body");

  console.log("== Claude API ==");
  const key = keyFromEnv();
  if (!key) fail("ANTHROPIC_API_KEY is missing. Run: hack secret set ANTHROPIC_API_KEY, then hack secret env");
  else {
    const t2 = Date.now();
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: "claude-sonnet-5-6", max_tokens: 200,
        messages: [{ role: "user", content: "Rewrite so a second shipment cannot double count. SQL only, no code fence: SELECT SUM(o.amount) FROM orders o JOIN shipments s ON s.order_id = o.id" }],
      }),
    });
    if (!res.ok) fail(`Claude answered with status ${res.status}${res.status === 401 ? ": the key is wrong" : ""}`);
    else {
      const data = await res.json();
      console.log(`model: ${data.model}, ${Date.now() - t2} ms`);
      console.log(`reply: ${data.content.map((b) => b.text ?? "").join("").trim().replace(/\s+/g, " ")}`);
    }
  }
} catch (err) {
  fail(err.message);
}
stop();
console.log(failed ? "SPIKE FAILED" : "SPIKE PASSED");
process.exit(failed ? 1 : 0);
