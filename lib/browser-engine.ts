"use client";
// DuckDB WASM in the browser. The engine files come from this site's own /duckdb folder.
import * as duckdb from "@duckdb/duckdb-wasm";
import type { Answer, Run } from "./checks";

let engine: Promise<Run> | null = null;

export function browserEngine(): Promise<Run> {
  engine ??= start();
  return engine;
}

async function start(): Promise<Run> {
  const base = `${window.location.origin}/duckdb/`;
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: `${base}duckdb-mvp.wasm`, mainWorker: `${base}duckdb-browser-mvp.worker.js` },
    eh: { mainModule: `${base}duckdb-eh.wasm`, mainWorker: `${base}duckdb-browser-eh.worker.js` },
  });
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule);
  const conn = await db.connect();
  // The JSON extension comes from this site too, so nothing is asked of any other host.
  for (const setting of ["custom_extension_repository", "autoinstall_extension_repository"]) await conn.query(`SET ${setting} = '${base}ext'`);
  return async (sql: string): Promise<Answer> => {
    const table = await conn.query(sql);
    const columns = table.schema.fields.map((f) => f.name);
    const rows = table.toArray().map((r) => {
      const o = r as Record<string, unknown>;
      return columns.map((c) => (o[c] === null || o[c] === undefined ? null : String(o[c])));
    });
    return { columns, rows };
  };
}
