"use client";
// DuckDB WASM in the browser. The engine files come from this site's own /duckdb folder.
import * as duckdb from "@duckdb/duckdb-wasm";
import type { Answer, Run } from "./checks";
import type { Engine } from "./own";

let engine: Promise<Engine> | null = null;
let worker: Worker | null = null;

/** The engine with a way to hand it a file. The file stays in this tab's memory. */
export function browserDb(): Promise<Engine> {
  engine ??= start();
  return engine;
}
export const browserEngine = async (): Promise<Run> => (await browserDb()).run;

/** Thrown when a run took too long. The engine was stopped, so its tables are gone and the next run starts a new one. */
export class TooLong extends Error {}

// One connection, one set of tables: runs go one at a time.
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(fn: () => Promise<T>, limitMs = 0): Promise<T> {
  const go = async () => {
    if (!limitMs) return fn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => { worker?.terminate(); engine = worker = null; no(new TooLong()); }, limitMs); });
    try { return await Promise.race([fn(), late]); } finally { clearTimeout(timer); }
  };
  const p = chain.then(go, go);
  chain = p.catch(() => {});
  return p;
}

async function start(): Promise<Engine> {
  const base = `${window.location.origin}/duckdb/`;
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: `${base}duckdb-mvp.wasm`, mainWorker: `${base}duckdb-browser-mvp.worker.js` },
    eh: { mainModule: `${base}duckdb-eh.wasm`, mainWorker: `${base}duckdb-browser-eh.worker.js` },
  });
  worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule);
  const conn = await db.connect();
  // The JSON extension comes from this site too, so nothing is asked of any other host.
  for (const setting of ["custom_extension_repository", "autoinstall_extension_repository"]) await conn.query(`SET ${setting} = '${base}ext'`);
  const run = async (sql: string): Promise<Answer> => {
    const table = await conn.query(sql);
    const columns = table.schema.fields.map((f) => f.name);
    const rows = table.toArray().map((r) => {
      const o = r as Record<string, unknown>;
      return columns.map((c) => (o[c] === null || o[c] === undefined ? null : String(o[c])));
    });
    return { columns, rows };
  };
  return { run, put: async (name, text) => { await db.registerFileText(name, text); } };
}
