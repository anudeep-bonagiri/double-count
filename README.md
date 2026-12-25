# Double Count

For analysts who let AI write SQL: the three-row table that proves your query counts the same order twice.

Live at https://anudeepb.tech/hackathon/frontier

![The dock after one shipment row is added: the counter reads 0400 as written and 0300 fixed, and the sign says "Order 7 has 2 shipments, so its $100 was counted twice."](docs/dock.png)

![Order 7 splits into two boxes and the total jumps from 300 to 400](docs/media/cut.gif)

![Out of 10 wrong queries: the database caught 0, Claude Opus 10 with an opinion, Double Count 10 with the exact row](docs/media/ours-vs-theirs.png)

## What runs today

One page, drawn as a loading dock. A belt carries one box per row the query joined. An eye counts each box as it passes, and a counter with number wheels shows the total. The page opens on the first sample: order 7 ($100) and order 8 ($200) stand on the belt and the counter reads 300. Nothing rolls until DuckDB has answered in your browser.
Then the cut plays by itself, once, a moment later. The cut adds one shipment row and reruns the query, and the saved rewrite runs on the same table. Only then does anything move. The box becomes two, the eye counts order 7 a second time, the "as written" window flips from 300 to 400, the "fixed" window under it shows 300, and a sign says what happened in one sentence. The belt stops there.
Tap or click the cut box to replay it. A click or a key press before the cut hands it to you: tap the order 7 box, or swipe down across it. "Start over" puts the box back.
Press "See the fix" to run the rewrite on the belt: the eye counts each order once.
After the fix, "Next" opens the second sample and then the third. On those two a button adds the one row. Below the dock you can pick any of the three, or paste your own query and press "Run my query". It runs against the sample tables, and their table and column names are printed above the box. "Show the rows" opens the plain table of rows and the three totals.
Boxes are drawn only for the three samples and their saved fixes, and only when they add up to the real answer. For an edited query or a rewrite from Claude the belt is empty and the counter shows the totals alone. Only order 7 can be cut.
The "belt" and "sound" switches are above the paste box, with the time of the last run. "belt" stops the belt and "sound" turns on belt and counter sounds. With reduced motion set, the page opens on the finished cut with both numbers, the dock stands still, and it works by tap.

| Check | The one row it adds | Sample result |
| --- | --- | --- |
| Second row on a join | a second shipment for one order | 300 becomes 400: "Order 7 has 2 shipments, so its $100 was counted twice." |
| NULL inside NOT IN | a row whose key is NULL in the inner table | 1 becomes 0 |
| Midnight on the end date | a row at 00:00:00 on the BETWEEN end date | 300 becomes 400, and the same row one second later is not counted |

Then a fix is rerun on the same breaking table. It is shown only if it gives the old answer on the starting table and stops moving on the breaking table. Then both are run again with every amount the same, which is what catches `SUM(DISTINCT amount)`: it looks right only while no two orders cost the same. The fix is either the hand-written one saved with each sample or a rewrite from Claude (claude-sonnet-5-6).

## Your own tables

"Use your own tables", under the paste box, opens a second desk (or open the page with `#own` at the end). Drop one to four CSV files, or paste one as text, and the same three checks run on your rows.

- It reads quotes, commas inside fields, empty cells, headers with spaces, dates, and amounts like "$1,200.00". It says what it changed. The limits are 10 MB and 200,000 rows a file, and a run stops after 60 seconds.
- It works out which column joins which table, which side has one row, and which row to add, and prints that in words. Where it had to guess, you can change the guess.
- It raises an alarm only with two proofs from your own rows: the join repeats a row that the total adds up, and one more row moves that total. For a `NOT IN` it needs an empty cell that is really in your file.
- It also shows the total with each row counted once, when it can work that out.
- When it can't tell, it says "I can't check this one, because ..." and gives no verdict. That covers a `COUNT(*)` whose name points at no table, a price that may be meant once per sale, `SUM(DISTINCT ...)`, `UNION`, `COUNT(*) OVER (...)`, and a query that answers differently each time.

[public/sample](public/sample) holds two small files to try, invoices and payments. The made-up invoice 103 was paid in three parts, so a plain join says the paid invoices come to 11,860.00. They come to 5,680.00.

## Where your data goes

- The query runs in DuckDB WASM inside the browser tab. No table rows leave the page.
- Your CSV files are read in the tab and never uploaded. Claude is not asked in that mode, so no row, column name or query is sent anywhere.
- The engine and its JSON extension are served by this site, so the page asks no other host for anything. The extension files in `engine/` are DuckDB's own signed builds for v1.5.4 (MIT).
- "Ask Claude for a rewrite" sends the query text, the column names and types, and the name of the failed check. It sends no rows.

## Not built yet

- The benchmark scoreboard. Only the first step is done: see below.

## Benchmark step done so far

`spike/bird.py` takes the 500 GPT-4 Turbo answers that ship in the [BIRD Mini-Dev](https://github.com/bird-bench/mini_dev) repo, translates each from SQLite to DuckDB with sqlglot, and runs it in DuckDB against that question's table layout with empty tables.
On 2026-12-23, 379 of 500 ran and 121 failed to translate or run. The run is recorded in docs/PROOF.md.
This shows the queries can run in DuckDB. It does not yet say how many double count.
BIRD Mini-Dev is licensed CC BY-SA 4.0.

## Run it

Needs Node 22 or newer. The browser tests need Google Chrome.

```
npm install
npm test               # 107 tests: the three checks, 16 everyday queries, your own tables and messy CSV files, on DuckDB WASM under Node
npm run dev            # the page, at http://localhost:3000
npm run spike          # DuckDB WASM in headless Chrome, the request list, and one Claude call
node scripts/e2e.mjs   # walks the page in headless Chrome: 300, one row added, 400, fix, 300 beside it, then your own tables
node scripts/drive.mjs  # with the page running on port 5533: swipes the cut and saves pictures in shots/
```

Stop `npm run dev` before `npm run spike` or `node scripts/e2e.mjs`, or pass `E2E_URL=http://localhost:3000` to the walk. Each starts its own dev server, and Next allows one per folder.

`npm run spike` opens the test page at [app/spike/page.tsx](app/spike/page.tsx), so that page is also on the live site at /spike. `node spike/browser.mjs` runs the first spike on the blank page in spike/web. Both runs are recorded in [docs/PROOF.md](docs/PROOF.md).

"Ask Claude for a rewrite" and the Claude part of the spike need `ANTHROPIC_API_KEY` in `.env.local`. Without it the button is hidden and the saved fixes still work.

The benchmark step needs Python with `sqlglot` and `duckdb`, and a clone of the BIRD Mini-Dev repo:

```
python -I spike/bird.py <path to mini_dev> 500
```

## How the fan-out check decides

It reads DuckDB's own parser output (`json_serialize_sql`) to find which table each SUM, COUNT or AVG comes from and which columns the join uses. Each column of the answer is judged on its own: adding a shipment should not move `SUM(o.amount)`, even when `COUNT(s.id)` beside it should. It then adds one row to a joined table and looks at the totals that do not come from it. If one moves, a row on the other side was counted again. A table joined on its own `id` column is treated as the one side and is not given a second row. COUNT(*) names no column, so it is read as a count of the first table in its FROM, unless its alias names another table (`COUNT(*) AS shipments`). A total inside `CASE` is read by what the `CASE` returns, and a window total (`SUM(...) OVER ()`) is compared line by line, so a longer list alone is not an alarm.

### How often is it wrong?

The tests hold 16 ways people write this query. 10 count an order twice and 6 are right. The check catches all 10 and flags none of the 6. I wrote the 16 queries myself, and two of the 10 (a window total and a total inside `CASE`) were missed until I went back and taught it to read them, so this is not a measure of queries it has never seen.

Asking a large AI "is this right?" does as well on these 16: claude-opus-5-5 caught all 10 with no false alarm, and the smaller claude-haiku-5-5 caught 9 with one (the run is in [spike/ask-ai.json](spike/ask-ai.json)). The difference is what you get back. The AI gives an opinion. Double Count runs the query and shows the row that proves it.

On your own tables, the tests hold 12 wrong queries it catches, 20 right ones it leaves alone and 6 it declines to judge, on tables shaped nothing like the sample's. [test/random.test.ts](test/random.test.ts) then runs 32 right queries and 9 wrong ones over 60 small made-up shops: no alarm in 1,920 runs of a right query, and an alarm for each of the 324 wrong answers. I wrote those queries too.

Where it is in the code:

- [lib/checks.ts](lib/checks.ts): `parse` calls `json_serialize_sql`, `checkFanOut` picks the table and adds the row, and `verifyFix` reruns a rewrite on the starting table and the breaking table.
- [app/api/rewrite/route.ts](app/api/rewrite/route.ts): the one call to Claude.
- [lib/own.ts](lib/own.ts) and [lib/csv.ts](lib/csv.ts): the checks on your own tables, and the CSV reader.
- [test/checks.test.ts](test/checks.test.ts): the tests of the three checks. One of them feeds `verifyFix` a DISTINCT rewrite, and it is rejected because the sum still moves.

## What it is made with

- I built this with the AI coding assistant Claude Code, from my own idea and choices.
- The page calls the Claude API (claude-sonnet-5-6) for one button, "Ask Claude for a rewrite".
- Open-source parts: Next.js, React, DuckDB WASM, TypeScript, Vitest, Playwright, and the fonts Saira Stencil One and Sometype Mono. The benchmark step uses Python, sqlglot and DuckDB.
- Data: BIRD Mini-Dev (CC BY-SA 4.0) for the benchmark step. The sample rows on the page are made up.
