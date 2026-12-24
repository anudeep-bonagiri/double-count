# Double Count

For analysts who let AI write SQL: the three-row table that proves your query counts the same order twice.

## What runs today

One page. Pick one of three sample queries, or edit the query, and press "Run the three checks".
Each check adds one row that should not move the answer, reruns the query in your browser, and shows the before and after numbers with the table that broke it.

| Check | The one row it adds | Sample result |
| --- | --- | --- |
| Second row on a join | a second shipment for one order | 300 becomes 400: "Order 7 has 2 shipments, so its $100 was counted twice." |
| NULL inside NOT IN | a row whose key is NULL in the inner table | 1 becomes 0 |
| Midnight on the end date | a row at 00:00:00 on the BETWEEN end date | 300 becomes 400, and the same row one second later is not counted |

Then a fix is rerun on the same breaking table. It is shown only if it gives the old answer on the starting table and stops moving on the breaking table. The fix is either the hand-written one saved with each sample or a rewrite from Claude (claude-sonnet-5-6).

## Where your data goes

- The query runs in DuckDB WASM inside the browser tab. No table rows leave the page.
- The engine downloads one file, its JSON extension, from extensions.duckdb.org the first time it reads a query.
- "Ask Claude for a fix" sends the query text, the column names and types, and the name of the failed check. It sends no rows.

## Not built yet

- Drafting starting rows for your own table layout. Today an edited query runs against the sample tables.
- The benchmark scoreboard. Only the first step is done: see below.
- The page is not deployed yet.

## Benchmark step done so far

`spike/bird.py` takes the 500 GPT-4 Turbo answers that ship in the [BIRD Mini-Dev](https://github.com/bird-bench/mini_dev) repo, translates each from SQLite to DuckDB with sqlglot, and runs it in DuckDB against that question's table layout with empty tables.
On 2026-12-23, 379 of 500 ran and 121 failed to translate or run. The run is recorded in docs/PROOF.md.
This shows the queries can run in DuckDB. It does not yet say how many double count.
BIRD Mini-Dev is licensed CC BY-SA 4.0.

## Run it

Needs Node 22 or newer. The browser tests need Google Chrome.

```
npm install
npm test               # 11 tests of the three checks, on DuckDB WASM under Node
npm run dev            # the page, at http://localhost:3000
npm run spike          # DuckDB WASM in headless Chrome, the request list, and one Claude call
node scripts/e2e.mjs   # walks the page in headless Chrome: 300, 400 in red, fix, 300 in green
```

"Ask Claude for a fix" and the Claude part of the spike need `ANTHROPIC_API_KEY` in `.env.local`. Without it the page says Claude is not connected and the saved fixes still work.

The benchmark step needs Python with `sqlglot` and `duckdb`, and a clone of the BIRD Mini-Dev repo:

```
python -I spike/bird.py <path to mini_dev> 500
```

## How the fan-out check decides

It reads DuckDB's own parser output (`json_serialize_sql`) to find which table each SUM, COUNT or AVG comes from and which columns the join uses. It then adds one row to a joined table that no total comes from. If the answer moves, a row on the other side was counted again. A table joined on its own `id` column is treated as the one side and is not given a second row.
