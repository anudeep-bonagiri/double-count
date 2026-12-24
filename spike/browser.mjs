// Spike, part 1 (no key needed): DuckDB WASM in a real browser on a blank Next.js page.
// Starts the page in spike/web, opens it in headless Chrome, records every network
// request the page makes, and prints the values the page got back.
// Usage: node spike/browser.mjs [url]   (give a url to test a deployed page instead)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];
let tmp;
function cleanup() {
  for (const k of kids) { try { process.kill(-k.pid, "SIGTERM"); } catch {} }
  if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
}
function fail(line) {
  console.log("FAIL: " + line);
  cleanup();
  process.exit(1);
}

async function startPage() {
  const dist = path.join(root, "node_modules/@duckdb/duckdb-wasm/dist");
  const pub = path.join(here, "web/public/duckdb");
  fs.mkdirSync(pub, { recursive: true });
  for (const f of ["duckdb-eh.wasm", "duckdb-browser-eh.worker.js"]) {
    if (!fs.existsSync(path.join(dist, f))) fail(`missing ${f} in node_modules. Run npm install first.`);
    fs.copyFileSync(path.join(dist, f), path.join(pub, f));
  }
  const port = 4300 + Math.floor(Math.random() * 500);
  const next = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "dev", path.join(here, "web"), "-p", String(port)],
    { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  kids.push(next);
  let log = "";
  next.stdout.on("data", (d) => (log += d));
  next.stderr.on("data", (d) => (log += d));
  const url = `http://localhost:${port}/`;
  for (let i = 0; i < 120; i++) {
    if (next.exitCode !== null) fail("next dev stopped: " + log.trim().split("\n").slice(-3).join(" | "));
    try { const r = await fetch(url); if (r.ok) return url; } catch {}
    await sleep(500);
  }
  fail("next dev did not answer in 60 s: " + log.trim().split("\n").slice(-3).join(" | "));
}

async function openChrome() {
  if (!fs.existsSync(CHROME)) fail("Chrome not found at " + CHROME + ". Set CHROME_PATH.");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dc-spike-"));
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + tmp, "--no-first-run", "--disable-extensions", "about:blank"],
    { detached: true, stdio: "ignore" });
  kids.push(chrome);
  const portFile = path.join(tmp, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  if (!fs.existsSync(portFile)) fail("Chrome did not start.");
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("no devtools socket")); });
  let id = 0;
  const waiting = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((res) => {
    const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  return { send, events };
}

const given = process.argv[2];
const url = given || (await startPage());
const { send, events } = await openChrome();
// Watch the page and its workers: the DuckDB worker is where rows would leave from.
await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
await send("Network.enable");
await send("Page.enable");
await send("Runtime.enable");
const seenSessions = new Set();
const watchWorkers = async () => {
  for (const e of events) {
    if (e.method === "Target.attachedToTarget" && !seenSessions.has(e.params.sessionId)) {
      seenSessions.add(e.params.sessionId);
      await send("Network.enable", {}, e.params.sessionId);
    }
  }
};
const t0 = Date.now();
await send("Page.navigate", { url });
let out = null;
for (let i = 0; i < 240 && !out; i++) {
  await sleep(250);
  await watchWorkers();
  const r = await send("Runtime.evaluate", { expression: "JSON.stringify(window.__spike || null)", returnByValue: true });
  out = JSON.parse(r.result?.result?.value || "null");
}
const wallMs = Date.now() - t0;
if (!out) {
  // Say what the browser saw, so the failure is not a guess.
  for (const e of events) {
    if (e.method === "Runtime.exceptionThrown") console.log("  page error: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text).split("\n")[0]);
    if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") console.log("  console error: " + e.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 300));
    if (e.method === "Network.responseReceived" && e.params.response.status >= 400) console.log(`  ${e.params.response.status} ${e.params.response.url}`);
    if (e.method === "Network.loadingFailed") console.log("  load failed: " + e.params.errorText);
  }
  const dom = await send("Runtime.evaluate", { expression: "(window.__step || 'no step') + ' / ' + (document.body ? document.body.innerText.slice(0, 300) : '')", returnByValue: true });
  console.log("  page text: " + JSON.stringify(dom.result?.result?.value));
  fail("the page gave no result in 60 s. DuckDB WASM did not load or run.");
}
if (out.error) fail("DuckDB WASM errored in the browser: " + out.error);
await sleep(1500); // let any late request show up
await watchWorkers();

const reqs = events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => e.params.request);
const sockets = events.filter((e) => e.method === "Network.webSocketCreated").map((e) => e.params.url);
const framesSent = events.filter((e) => e.method === "Network.webSocketFrameSent").map((e) => e.params.response.payloadData);
const withBody = reqs.filter((r) => r.hasPostData || !["GET", "HEAD"].includes(r.method));
const pageHost = new URL(url).host;
const offSite = reqs.filter((r) => /^https?:/.test(r.url) && new URL(r.url).host !== pageHost);
// The rows are order 7, $100, shipments 1 and 2. Look for them in anything that went out.
const rowMarks = ["INSERT INTO", "100.00", "order_id"];
const leaks = [...reqs.map((r) => r.url + " " + (r.postData || "")), ...framesSent].filter((s) => rowMarks.some((m) => s.includes(m)));

console.log("page: " + url);
console.log("duckdb in browser: " + out.version);
console.log("query: " + out.query);
console.log(`answer with 1 shipment:  ${out.before.value}  (${out.before.ms} ms)`);
console.log(`answer with 2 shipments: ${out.after.value}  (${out.after.ms} ms)`);
const sorted = [...out.rerunMs].sort((a, b) => a - b);
if (out.before.scale) console.log(`  note: Arrow returned the DECIMAL as ${out.before.raw} and ${out.after.raw} (unscaled, scale ${out.before.scale}); the page divides by 10^scale`);
console.log(`time to first value: ${out.msToFirstValue} ms inside the page, ${wallMs} ms from navigation to result seen`);
console.log(`20 reruns after that: median ${sorted[10]} ms, slowest ${sorted[19]} ms`);
console.log(`network: ${reqs.length} requests, ${withBody.length} with a body, ${offSite.length} to another host, ${sockets.length} websockets, ${framesSent.length} frames sent, ${seenSessions.size} worker(s) watched`);
for (const r of withBody) console.log("  body request: " + r.method + " " + r.url);
for (const r of offSite) console.log("  other host: " + r.url);
for (const s of sockets) console.log("  websocket: " + s);

const problems = [];
if (Number(out.before.value) !== 100 || Number(out.after.value) !== 200) problems.push("answer did not go from 100 to 200");
if (withBody.length) problems.push("a request with a body went out");
if (leaks.length) problems.push("row data was seen in outgoing traffic");

if (!out.parser.ok) {
  problems.push("json_serialize_sql failed in the WASM build: " + out.parser.error);
} else {
  const tree = JSON.parse(out.parser.json);
  const tables = {}; // alias -> table
  const sums = [];
  (function walk(n) {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    if (n.type === "BASE_TABLE" && n.table_name) tables[n.alias || n.table_name] = n.table_name;
    if (n.class === "FUNCTION" && String(n.function_name).toLowerCase() === "sum") {
      for (const c of n.children || []) if (c.class === "COLUMN_REF") sums.push(c.column_names);
    }
    Object.values(n).forEach(walk);
  })(tree);
  console.log(`json_serialize_sql: ok, ${out.parser.json.length} characters of JSON (${out.parser.ms} ms), error flag ${tree.error}`);
  console.log("  tables it names: " + Object.entries(tables).map(([a, t]) => `${t} (alias ${a})`).join(", "));
  for (const s of sums) console.log(`  column inside SUM: ${s.join(".")}  ->  table ${tables[s[0]] || "unknown"}`);
  const names = Object.values(tables);
  if (tree.error) problems.push("json_serialize_sql reported an error");
  if (!names.includes("orders") || !names.includes("shipments")) problems.push("parser output does not name both tables");
  if (!sums.some((s) => s[s.length - 1] === "amount" && tables[s[0]] === "orders")) problems.push("parser output does not tie SUM to orders.amount");
}

cleanup();
if (problems.length) { console.log("FAIL: " + problems.join("; ")); process.exit(1); }
console.log("PASS: 100 became 200 in the browser, no request carried rows, and the parser output names both tables and the SUM column");
process.exit(0);
