"use client";
// The spike from briefs/spike.md: one real value back from DuckDB WASM in the browser.
import { useEffect, useState } from "react";
import { browserEngine } from "../../lib/browser-engine";

let started = false; // React runs effects twice in dev. The spike must insert once.
const QUERY = "SELECT SUM(o.amount) FROM orders o JOIN shipments s ON s.order_id = o.id";

export default function Spike() {
  const [out, setOut] = useState("running");
  useEffect(() => {
    if (started) return;
    started = true;
    (async () => {
      const t0 = performance.now();
      const run = await browserEngine();
      const version = (await run("SELECT version()")).rows[0][0];
      await run("CREATE OR REPLACE TABLE orders (id INTEGER, amount INTEGER)");
      await run("CREATE OR REPLACE TABLE shipments (id INTEGER, order_id INTEGER)");
      await run("INSERT INTO orders VALUES (7, 100)");
      await run("INSERT INTO shipments VALUES (1, 7)");
      const before = (await run(`SELECT (${QUERY})::VARCHAR`)).rows[0][0];
      const firstValueMs = Math.round(performance.now() - t0);
      await run("INSERT INTO shipments VALUES (2, 7)");
      const t1 = performance.now();
      const after = (await run(`SELECT (${QUERY})::VARCHAR`)).rows[0][0];
      const rerunMs = Math.round(performance.now() - t1);
      const ast = (await run(`SELECT json_serialize_sql('${QUERY}')::VARCHAR`)).rows[0][0];
      setOut(JSON.stringify({ version, before, after, firstValueMs, rerunMs, ast }));
    })().catch((err) => setOut(JSON.stringify({ error: String(err) })));
  }, []);
  return <pre id="result">{out}</pre>;
}
