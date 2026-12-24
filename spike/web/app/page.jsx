"use client";
// Spike page. Runs DuckDB WASM in the browser and puts what it got on window.__spike.
import { useEffect, useState } from "react";
import * as duckdb from "@duckdb/duckdb-wasm";

const QUERY = "SELECT SUM(o.amount) FROM orders o JOIN shipments s ON s.order_id = o.id";

async function run() {
  const t0 = performance.now();
  const out = { query: QUERY, steps: [] };
  const worker = new Worker("/duckdb/duckdb-browser-eh.worker.js");
  const workerFailed = new Promise((_, reject) => {
    worker.onerror = (e) => reject(new Error("worker failed: " + (e.message || "could not load")));
  });
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  window.__step = "instantiate";
  await Promise.race([db.instantiate(new URL("/duckdb/duckdb-eh.wasm", location.href).href), workerFailed]);
  window.__step = "connect";
  const con = await db.connect();
  window.__step = "query";
  const one = async (sql) => {
    const t = performance.now();
    const table = await con.query(sql);
    let value = table.numRows ? table.get(0).toArray()[0] : null;
    // Arrow hands a DECIMAL back as its unscaled integer (100.00 arrives as 10000). Apply the scale.
    const scale = table.schema.fields[0]?.type?.scale;
    const raw = value == null ? null : String(value);
    if (value != null && scale) value = Number(value) / 10 ** scale;
    return { value: value == null ? null : String(value), raw, scale: scale || 0, ms: Math.round((performance.now() - t) * 10) / 10 };
  };
  out.version = (await one("SELECT version()")).value;
  await con.query("CREATE TABLE orders (id INTEGER, amount DECIMAL(10,2))");
  await con.query("CREATE TABLE shipments (id INTEGER, order_id INTEGER)");
  await con.query("INSERT INTO orders VALUES (7, 100)");
  await con.query("INSERT INTO shipments VALUES (1, 7)");
  const before = await one(QUERY);
  out.msToFirstValue = Math.round(performance.now() - t0);
  await con.query("INSERT INTO shipments VALUES (2, 7)");
  const after = await one(QUERY);
  out.before = before;
  out.after = after;
  const again = [];
  for (let i = 0; i < 20; i++) again.push((await one(QUERY)).ms);
  out.rerunMs = again;
  try {
    const parsed = await one("SELECT json_serialize_sql('" + QUERY.replace(/'/g, "''") + "')");
    out.parser = { ok: true, json: parsed.value, ms: parsed.ms };
  } catch (err) {
    out.parser = { ok: false, error: String(err && err.message ? err.message : err) };
  }
  return out;
}

export default function Page() {
  const [text, setText] = useState("running");
  useEffect(() => {
    run()
      .then((out) => {
        window.__spike = out;
        setText(JSON.stringify(out, null, 2));
      })
      .catch((err) => {
        window.__spike = { error: String(err && err.message ? err.message : err) };
        setText("error: " + window.__spike.error);
      });
  }, []);
  return <pre id="out">{text}</pre>;
}
