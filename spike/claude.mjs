// Spike, part 2 (needs ANTHROPIC_API_KEY): one real call to the Claude API.
// Asks for starting rows for the demo query and prints what came back and how long it took.
const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.log("MISSING: ANTHROPIC_API_KEY is not set. Run: hack secret set ANTHROPIC_API_KEY, then hack secret env");
  process.exit(1);
}
const model = process.env.SPIKE_MODEL || "claude-haiku-5-5";
const prompt =
  "Tables: orders(id INTEGER, amount DECIMAL), shipments(id INTEGER, order_id INTEGER). " +
  "Query: SELECT SUM(o.amount) FROM orders o JOIN shipments s ON s.order_id = o.id. " +
  "Reply with only two SQL INSERT statements, one row per table, so the query returns 100.";
const t0 = Date.now();
let res;
try {
  res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 200, messages: [{ role: "user", content: prompt }] }),
  });
} catch (err) {
  console.log("FAIL: could not reach api.anthropic.com: " + err.message);
  process.exit(1);
}
const ms = Date.now() - t0;
const body = await res.json().catch(() => ({}));
if (res.status === 401) {
  console.log("WRONG KEY: the Claude API refused ANTHROPIC_API_KEY (401). Set a working key with: hack secret set ANTHROPIC_API_KEY");
  process.exit(1);
}
if (!res.ok) {
  console.log(`FAIL: Claude API answered ${res.status}: ${body?.error?.type || ""} ${body?.error?.message || ""}`.trim());
  process.exit(1);
}
const text = (body.content || []).map((c) => c.text || "").join("").trim();
console.log(`claude api: ${res.status} from ${body.model} in ${ms} ms, ${body.usage?.input_tokens} tokens in, ${body.usage?.output_tokens} tokens out`);
console.log("draft rows it wrote:");
for (const line of text.split("\n")) console.log("  " + line);
if (!/insert\s+into/i.test(text)) {
  console.log("FAIL: the reply has no INSERT statement");
  process.exit(1);
}
console.log("PASS: the Claude API returned draft rows");
