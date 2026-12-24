# Proof it runs live

Newest last. Each entry is a real run of the sponsor's tech in this project.
- `hack prove -- <command>` runs the command with .env.local loaded and records what it printed.
- `hack prove --saw "what you saw"` records a run only a person can do: a camera on your face, a phone, a device.

## 2026-12-23 22:58 PASS command: `node spike/run.mjs`
Commit: no commit yet
Exit 0 in 7 s
```
== DuckDB WASM in Chrome (headless) ==
DuckDB version:            v1.5.4
SUM with one shipment:     100
SUM with two shipments:    200
page open to first value:  2089 ms (engine start to first value 1293 ms)
rerun after the insert:    2 ms
json_serialize_sql tables: orders, shipments
json_serialize_sql SUM of: "o","amount"
== Network requests made by the page ==
to this site:      22 (0 not GET)
to other hosts:    1
  GET https://extensions.duckdb.org/v1.5.4/wasm_eh/json.duckdb_extension.wasm
carrying a body:   0
== Claude API ==
model: claude-sonnet-5-6, 1326 ms
reply: SELECT SUM(o.amount) FROM orders o WHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)
SPIKE PASSED
```

## 2026-12-23 22:58 PASS command: `.venv/bin/python -I spike/bird.py data/mini_dev 500`
Commit: no commit yet
Exit 0 in 8 s
```
source: predict_mini_dev_gpt-4-turbo_sqlite.json (first 500 questions by id)
sqlglot 30.41.0, duckdb 2.0.1
run in DuckDB as written:           376 of 500
run in DuckDB after sqlglot:        379 of 500
failed to translate or run:         121 of 500
   49  sqlglot: Error tokenizing 
   29  Binder Error: column 
   17  Binder Error: No function matches the given name and argumen
   11  Parser Error: syntax error at or near 
    5  Binder Error: Table 
    4  Binder Error: Ambiguous reference to column name 
    1  Binder Error: Could not choose a best candidate function for
    1  Binder Error: Referenced table 
  example q5 (debit_card_specializing): Binder Error: column "Date" must appear in the GROUP BY clause or must be part of an aggregate function.
  example q7 (debit_card_specializing): Binder Error: column "PercentageIncrease" must appear in the GROUP BY clause or must be part of an aggregate f
  example q15 (debit_card_specializing): Binder Error: No function matches the given name and argument types 'substring(DATE, INTEGER_LITERAL, INTEGER_
  example q28 (debit_card_specializing): Binder Error: column "Currency" must appear in the GROUP BY clause or must be part of an aggregate function.
  example q31 (student_club): sqlglot: Error tokenizing 'omen's Soccer'
PASS: at least half run in DuckDB
```

## 2026-12-23 22:59 PASS command: `node spike/browser.mjs`
Commit: no commit yet
Exit 0 in 6 s
```
page: http://localhost:4600/
duckdb in browser: v1.5.4
query: SELECT SUM(o.amount) FROM orders o JOIN shipments s ON s.order_id = o.id
answer with 1 shipment:  100  (21.1 ms)
answer with 2 shipments: 200  (1.5 ms)
  note: Arrow returned the DECIMAL as 10000 and 20000 (unscaled, scale 2); the page divides by 10^scale
time to first value: 1007 ms inside the page, 1805 ms from navigation to result seen
20 reruns after that: median 0.9 ms, slowest 2.1 ms
network: 23 requests, 0 with a body, 2 to another host, 1 websockets, 14 frames sent, 2 worker(s) watched
  other host: https://extensions.duckdb.org/v1.5.4/wasm_eh/json.duckdb_extension.wasm
  other host: https://extensions.duckdb.org/v1.5.4/wasm_eh/json.duckdb_extension.wasm
  websocket: ws://localhost:4600/_next/hmr?id=WtBDBWavzR6_Qst2-zEY4
json_serialize_sql: ok, 1481 characters of JSON (367.7 ms), error flag false
  tables it names: orders (alias o), shipments (alias s)
  column inside SUM: o.amount  ->  table orders
PASS: 100 became 200 in the browser, no request carried rows, and the parser output names both tables and the SUM column
```

## 2026-12-23 22:59 PASS command: `node spike/claude.mjs`
Commit: no commit yet
Exit 0 in 1 s
```
claude api: 200 from claude-haiku-5-5 in 803 ms, 122 tokens in, 125 tokens out
draft rows it wrote:
  INSERT INTO orders (id, amount) VALUES (1, 100);
  INSERT INTO shipments (id, order_id) VALUES (1, 1);
PASS: the Claude API returned draft rows
```
