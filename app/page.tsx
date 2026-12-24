"use client";
import { useState } from "react";
import { browserEngine } from "../lib/browser-engine";
import { runChecks, show, verifyFix, type CheckResult, type FixResult, type Table } from "../lib/checks";
import { samples } from "../lib/samples";

const NAMES: Record<string, string> = {
  "fan-out": "Second row on a join",
  "not-in-null": "NULL inside NOT IN",
  "between-end": "Midnight on the end date",
};

type Fix = { sql: string; source: string; result: FixResult };

function Grid({ table, added }: { table: Table; added?: { table: string; row: unknown[] } }) {
  const last = added?.table === table.name ? table.rows.length - 1 : -1;
  return (
    <div className="grid">
      <div className="grid-name">{table.name}</div>
      <table>
        <thead>
          <tr>{table.columns.map((c) => <th key={c.name}>{c.name}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className={i === last ? "added" : ""}>
              {row.map((cell, j) => <td key={j}>{cell === null ? "NULL" : String(cell)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {last >= 0 && <div className="added-note">+ 1 row added by the check</div>}
    </div>
  );
}

export default function Home() {
  const [sampleId, setSampleId] = useState(samples[0].id);
  const sample = samples.find((s) => s.id === sampleId)!;
  const [query, setQuery] = useState(sample.query);
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  function pick(id: string) {
    const s = samples.find((x) => x.id === id)!;
    setSampleId(s.id);
    setQuery(s.query);
    setResults(null);
    setFixes({});
    setNotes({});
    setError("");
  }

  async function check() {
    setBusy("Running your query in this browser");
    setError("");
    setFixes({});
    setNotes({});
    try {
      const run = await browserEngine();
      setResults(await runChecks(run, query, sample.tables));
    } catch (err) {
      setResults(null);
      setError(`DuckDB could not run this query: ${(err as Error).message.split("\n")[0]}`);
    }
    setBusy("");
  }

  async function tryFix(r: CheckResult, sql: string, source: string) {
    const run = await browserEngine();
    const result = await verifyFix(run, query, sql, sample.tables, r.breakingTables!);
    if (result.holds) {
      setFixes((f) => ({ ...f, [r.check]: { sql, source, result } }));
      setNotes((n) => ({ ...n, [r.check]: "" }));
    } else {
      setNotes((n) => ({ ...n, [r.check]: `${source} was rerun and not shown. ${result.reason}` }));
    }
  }

  async function askClaude(r: CheckResult) {
    setBusy("Asking Claude for a rewrite");
    try {
      const layout = sample.tables
        .map((t) => `${t.name}(${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")})`)
        .join("\n");
      const res = await fetch("/api/rewrite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, layout, check: r.check }),
      });
      const data = (await res.json()) as { sql?: string; model?: string; error?: string };
      if (!res.ok || !data.sql) setNotes((n) => ({ ...n, [r.check]: data.error ?? "Claude did not answer." }));
      else await tryFix(r, data.sql, `Claude's rewrite (${data.model})`);
    } catch {
      setNotes((n) => ({ ...n, [r.check]: "Claude is not connected." }));
    }
    setBusy("");
  }

  const edited = query.trim() !== sample.query.trim();

  return (
    <main>
      <h1>Double Count</h1>
      <p className="lede">
        Paste a SQL query. Three checks each add one row that should not move the answer, rerun the query, and show the
        smallest table that breaks it.
      </p>

      <div className="samples">
        {samples.map((s) => (
          <button key={s.id} className={s.id === sampleId ? "on" : ""} onClick={() => pick(s.id)}>
            {s.label}
          </button>
        ))}
      </div>

      <section className="two">
        <div>
          <label htmlFor="q">Query (DuckDB SQL)</label>
          <textarea id="q" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)} rows={6} />
          <button id="run" className="primary" onClick={check} disabled={!!busy}>
            Run the three checks
          </button>
          {busy && <span className="busy">{busy}</span>}
        </div>
        <div>
          <label>Starting table (sample rows saved with the page)</label>
          <div className="grids">{sample.tables.map((t) => <Grid key={t.name} table={t} />)}</div>
        </div>
      </section>

      {error && <p className="line red" id="error">{error}</p>}

      {results?.map((r) => {
        const fix = fixes[r.check];
        return (
          <section key={r.check} className={`card ${r.status}`} data-check={r.check} data-status={r.status}>
            <h2>{NAMES[r.check]}</h2>
            {r.status === "broken" ? (
              <>
                <div className="numbers">
                  <div><span>Before</span><b className="before">{show(r.before!)}</b></div>
                  <div className="arrow">one row added</div>
                  <div><span>After</span><b className="after bad">{show(r.after!)}</b></div>
                  {fix && (
                    <>
                      <div className="arrow">rewritten query, same table</div>
                      <div><span>Fixed</span><b className="fixed good">{show(fix.result.onBreaking!)}</b></div>
                    </>
                  )}
                </div>
                <p className={`line ${fix ? "green" : "red"}`}>{fix ? fix.result.reason : r.sentence}</p>
                {fix && <p className="was">Was: {r.sentence}</p>}
                <div className="grids">
                  {r.breakingTables!.map((t) => <Grid key={t.name} table={t} added={r.added} />)}
                </div>
                {fix ? (
                  <>
                    <label>{fix.source}</label>
                    <pre className="sql">{fix.sql}</pre>
                  </>
                ) : (
                  <div className="actions">
                    {!edited && r.check === sample.id && (
                      <button className="fix-saved" onClick={() => tryFix(r, sample.fix, "Hand-written fix saved with this sample")}>
                        Try the saved fix
                      </button>
                    )}
                    <button className="fix-claude" onClick={() => askClaude(r)} disabled={!!busy}>
                      Ask Claude for a fix
                    </button>
                  </div>
                )}
                {notes[r.check] && <p className="note">{notes[r.check]}</p>}
              </>
            ) : (
              <p className="line quiet">{r.sentence}</p>
            )}
          </section>
        );
      })}

      <footer>
        <p>
          Your query runs in DuckDB inside this browser tab. No table rows leave the page. The engine downloads one
          file, its JSON extension, from extensions.duckdb.org the first time it reads a query. If you ask Claude for a fix,
          the query text and the column names and types are sent to Claude. Every fix is rerun here before it is shown.
        </p>
        <p>
          Not built yet: drafting starting rows for your own table layout, and the benchmark scoreboard. You can edit
          the query, and it runs against the sample tables above.
        </p>
      </footer>
    </main>
  );
}
