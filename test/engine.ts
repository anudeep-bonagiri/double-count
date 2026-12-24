// The same DuckDB WASM build the page uses, run under Node for tests.
import { createRequire } from "node:module";
import path from "node:path";
import type { Answer, Run } from "../lib/checks";

const require = createRequire(import.meta.url);

export async function nodeEngine(): Promise<Run> {
  const duckdb = require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs");
  const dist = path.dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"));
  const bundles = {
    mvp: { mainModule: path.join(dist, "duckdb-mvp.wasm"), mainWorker: path.join(dist, "duckdb-node-mvp.worker.cjs") },
    eh: { mainModule: path.join(dist, "duckdb-eh.wasm"), mainWorker: path.join(dist, "duckdb-node-eh.worker.cjs") },
  };
  const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => {});
  const conn = db.connect();
  return async (sql: string): Promise<Answer> => {
    const table = conn.query(sql);
    const columns: string[] = table.schema.fields.map((f: { name: string }) => f.name);
    const rows = table.toArray().map((r: Record<string, unknown>) =>
      columns.map((c) => (r[c] === null || r[c] === undefined ? null : String(r[c]))),
    );
    return { columns, rows };
  };
}
