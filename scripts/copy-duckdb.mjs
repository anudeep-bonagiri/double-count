// Copies the DuckDB WASM engine into public/ so the page serves it itself.
import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const dist = path.dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"));
const out = path.resolve("public/duckdb");
mkdirSync(out, { recursive: true });
for (const f of ["duckdb-mvp.wasm", "duckdb-eh.wasm", "duckdb-browser-mvp.worker.js", "duckdb-browser-eh.worker.js"]) {
  copyFileSync(path.join(dist, f), path.join(out, f));
}
// The JSON extension, the parser the checks read queries with. DuckDB would fetch it from extensions.duckdb.org on every
// visit, and with that host slow or blocked the page never started. engine/ holds the official signed files (MIT) for this version.
cpSync("engine", path.join(out, "ext"), { recursive: true });
