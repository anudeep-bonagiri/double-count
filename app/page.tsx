"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { browserEngine } from "../lib/browser-engine";
import { answerOn, runChecks, show, verifyFix, type Answer, type CheckResult, type FixResult, type Table } from "../lib/checks";
import { buildRows, footsTo, listLines, type Line } from "../lib/lines";
import { samples } from "../lib/samples";

const NAMES: Record<string, string> = {
  "fan-out": "Second row on a join",
  "not-in-null": "NULL inside NOT IN",
  "between-end": "Midnight on the end date",
};
const HEADS = ["as written", "plus one row", "the fix"];
const MIN_LINES = 6;
const SAVED = "Hand-written fix saved with this sample";
const BEAT = 700; // the pause between column 2 and column 3 when the page plays the proof itself

type Start = { foot: Answer; lines: Line[] | null };
type Fix = { sql: string; source: string; result: FixResult; lines: Line[] | null };

// One DuckDB connection, one set of tables: runs go one at a time.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

const firstLine = (e: unknown) => (e as Error).message.split("\n")[0];

function figure(a: Answer | undefined, money: boolean): string {
  if (!a) return "";
  const s = show(a);
  const one = a.rows.length === 1 && a.rows[0].length === 1 && a.rows[0][0] !== null;
  return money && one && Number.isFinite(Number(s)) ? Number(s).toFixed(2) : s;
}
const amount = (v: string | null, money: boolean) => (v === null ? "" : money ? Number(v).toFixed(2) : v);

function Grid({ table, added }: { table: Table; added?: { table: string; row: unknown[] } }) {
  const last = added?.table === table.name ? table.rows.length - 1 : -1;
  return (
    <div className="grid">
      <table>
        <caption className="grid-name">{table.name}</caption>
        <thead>
          <tr>{table.columns.map((c) => <th key={c.name} scope="col">{c.name}</th>)}</tr>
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

const Ring = () => (
  <svg className="ring" aria-hidden="true">
    <ellipse cx="50%" cy="50%" rx="46%" ry="40%" pathLength={100} />
  </svg>
);

export default function Home() {
  const [sampleId, setSampleId] = useState(samples[0].id);
  const sample = samples.find((s) => s.id === sampleId)!;
  const [query, setQuery] = useState(sample.query);
  const [start, setStart] = useState<Start | null>(null);
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [afterLines, setAfterLines] = useState<Record<string, Line[] | null>>({});
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [pencil, setPencil] = useState<{ x: number; y: number; up: boolean } | null>(null);
  const turn = useRef(0);
  const fixing = useRef(-1); // the turn whose saved fix is already running
  const auto = useRef(true); // play the whole proof once per sample, so the headline's numbers are on the sheet
  const sheet = useRef<HTMLDivElement>(null);

  const edited = query.trim() !== sample.query.trim();

  function clear() {
    turn.current++;
    setResults(null);
    setActive(null);
    setAfterLines({});
    setFixes({});
    setNotes({});
    setError("");
  }

  // Column 1: the query as written, on the saved rows, run for real when the page opens.
  // Then the page plays the sample's own proof: the real check fills column 2 and the saved fix fills column 3.
  useEffect(() => {
    if (edited) return;
    let live = true;
    setStart(null);
    (async () => {
      try {
        const s = await serial(async () => {
          const run = await browserEngine();
          const foot = await answerOn(run, sample.query, sample.tables);
          const lines = await listLines(run, sample.lines, sample.tables);
          return { foot, lines: footsTo(lines, foot) ? lines : null };
        });
        if (!live) return;
        setStart(s);
      } catch (e) {
        if (live) setError(`DuckDB could not run this query: ${firstLine(e)}`);
        return;
      }
      if (!auto.current) return;
      auto.current = false;
      const res = await check();
      const mine = turn.current;
      const hit = res?.find((x) => x.check === sample.id && x.status === "broken");
      if (!hit) return;
      await new Promise((done) => setTimeout(done, BEAT));
      if (live && mine === turn.current) await tryFix(hit, sample.fix, SAVED, true);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, edited]);

  function pick(id: typeof sampleId) {
    clear();
    auto.current = id !== sampleId || edited;
    setSampleId(id);
    setQuery(samples.find((x) => x.id === id)!.query);
  }

  function edit(text: string) {
    clear();
    setQuery(text);
    if (text.trim() !== sample.query.trim()) setStart(null);
  }

  async function check() {
    clear();
    const mine = turn.current;
    setBusy("Running your query in this browser");
    try {
      const out = await serial(async () => {
        const run = await browserEngine();
        const foot = await answerOn(run, query, sample.tables);
        const res = await runChecks(run, query, sample.tables);
        const listed: Record<string, Line[] | null> = {};
        let lines: Line[] | null = null;
        if (!edited) {
          const l = await listLines(run, sample.lines, sample.tables);
          lines = footsTo(l, foot) ? l : null;
          for (const r of res) {
            if (r.status !== "broken") continue;
            const a = await listLines(run, sample.lines, r.breakingTables!);
            listed[r.check] = footsTo(a, r.after!) ? a : null;
          }
        }
        return { start: { foot, lines }, res, listed };
      });
      if (mine !== turn.current) return;
      setStart(out.start);
      setResults(out.res);
      setAfterLines(out.listed);
      setActive((out.res.find((r) => r.status === "broken") ?? out.res[0]).check);
      setBusy("");
      return out.res;
    } catch (err) {
      if (mine === turn.current) setError(`DuckDB could not run this query: ${firstLine(err)}`);
    }
    setBusy("");
  }

  async function tryFix(r: CheckResult, sql: string, source: string, saved: boolean) {
    const mine = turn.current;
    if (saved) {
      if (fixing.current === mine) return;
      fixing.current = mine;
    }
    const out = await serial(async () => {
      const run = await browserEngine();
      const result = await verifyFix(run, query, sql, sample.tables, r.breakingTables!);
      let lines: Line[] | null = null;
      if (result.holds && saved) {
        const l = await listLines(run, sample.fixLines, r.breakingTables!);
        lines = footsTo(l, result.onBreaking!) ? l : null;
      }
      return { result, lines };
    });
    if (mine !== turn.current) return;
    if (out.result.holds) {
      setFixes((f) => ({ ...f, [r.check]: { sql, source, ...out } }));
      setNotes((n) => ({ ...n, [r.check]: "" }));
    } else {
      setNotes((n) => ({ ...n, [r.check]: `${source} was rerun and not shown. ${out.result.reason}` }));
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
      else await tryFix(r, data.sql, `Claude's rewrite (${data.model})`, false);
    } catch {
      setNotes((n) => ({ ...n, [r.check]: "Claude is not connected." }));
    }
    setBusy("");
  }

  const r = results?.find((x) => x.check === active) ?? null;
  const broken = r?.status === "broken" ? r : null;
  const fix = broken ? fixes[broken.check] : undefined;
  const stage = !start ? "waiting" : !results ? "ready" : !broken ? "clean" : fix ? "fixed" : "broken";
  const money = !edited && sample.money;
  const canSave = !!broken && !edited && broken.check === sample.id;

  const c2 = broken ? afterLines[broken.check] ?? null : null;
  const rows = buildRows(start?.lines ?? null, c2, fix?.lines ?? null);
  const blanks = Math.max(0, MIN_LINES - rows.length);
  const ringed = (row: (typeof rows)[number]) => !!c2 && (row.c[0] === null) !== (row.c[1] === null);
  const feet = [figure(start?.foot, money), broken ? figure(broken.after, money) : "", fix ? figure(fix.result.onBreaking, money) : ""];
  const listed = !!start?.lines && (!broken || !!c2) && (!fix || !!fix.lines);
  const note = broken ? notes[broken.check] : "";

  // The pencil lies in the bottom margin with its point at the ring in the legend. It stands on its point at the ring while the total is wrong.
  useLayoutEffect(() => {
    const box = sheet.current;
    if (!box) return;
    const place = () => {
      const b = box.getBoundingClientRect();
      const mark = stage === "broken" ? box.querySelector(".ringed") ?? box.querySelector(".after") : null;
      const at = (mark ?? box.querySelector(".pencil-rest"))?.getBoundingClientRect();
      if (!at) return;
      setPencil(mark ? { x: at.right - b.left - 2, y: at.top - b.top + at.height * 0.72, up: true } : { x: at.right - b.left, y: at.top - b.top + at.height / 2, up: false });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    return () => ro.disconnect();
  }, [stage, rows.length, active]);

  return (
    <main data-stage={stage}>
      <header className="strip">
        <p className="title"><b>Double Count</b><span>checks the SQL an AI wrote</span></p>
        <h1>One more row and $300 becomes $400.</h1>
        <p className="lede">
          Paste the SQL an AI wrote for you. Double Count adds one row that should not change the answer, runs your
          query before and after in your browser, and shows the line that was added twice.
        </p>
      </header>

      <div className="ruled">
        <div className="page">
          <nav className="samples" aria-label="Sample queries">
            <span className="try">Try another bug:</span>
            {samples.map((s) => (
              <button key={s.id} className={s.id === sampleId ? "on" : ""} aria-pressed={s.id === sampleId} title={s.label} onClick={() => pick(s.id)}>
                {s.link}
              </button>
            ))}
          </nav>

          <section className="work" data-check={r?.check ?? sample.id} data-status={r?.status ?? "not-run"} aria-label="The worksheet">
            <div className="sheet-box" ref={sheet}>
              <table className="sheet">
                <caption className="sr">The rows the query added, one per line, in three runs: as written, with one row added, and with the fix.</caption>
                <thead>
                  <tr>
                    <th scope="col" className="no"><span className="sr">line</span></th>
                    <th scope="col" className="what">{edited ? "your query" : sample.what}</th>
                    {HEADS.map((h) => <th key={h} scope="col" className="m">{h}</th>)}
                  </tr>
                </thead>
                <tbody key={`${sampleId}-${stage === "waiting" ? 0 : 1}`}>
                  {rows.map((row, i) => (
                    <tr key={i} className={row.added ? "new" : ""}>
                      <th scope="row" className="no">{i + 1}</th>
                      <td className="what">{row.key}{row.detail ? <span> {row.detail}</span> : null}</td>
                      {row.c.map((v, j) => {
                        const ring = j === 1 && ringed(row);
                        return (
                          <td key={j} className={`m${ring ? " ringed" : ""}`} style={{ ["--i" as string]: i }}>
                            {v !== null && <span className="fig">{amount(v, money)}</span>}
                            {ring && <><Ring /><span className="sr">{v === null ? "missing here" : "ringed in red"}</span></>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {Array.from({ length: blanks }, (_, i) => (
                    <tr key={`b${i}`}>
                      <th scope="row" className="no">{rows.length + i + 1}</th>
                      <td className="what" /><td className="m" /><td className="m" /><td className="m" />
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="foot">
                    <th className="no" />
                    <th scope="row" className="what">total</th>
                    <td className="m"><b className="before">{feet[0]}</b></td>
                    <td className="m">{broken && <b className="after bad">{feet[1]}</b>}</td>
                    <td className="m">{fix && <b className="fixed good">{feet[2]}</b>}</td>
                  </tr>
                  <tr className="tie-row" aria-hidden="true">
                    <td colSpan={2} />
                    <td colSpan={3}>
                      {fix && (
                        <div className="tie">
                          <svg viewBox="0 0 20 18" width="20" height="18"><path d="M2 9 L8 16 L18 2" pathLength={100} /></svg>
                        </div>
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>

              <p className="legend">
                <span className="pencil-rest" />
                <span className={broken ? "" : "off"}>
                  <svg className="key" viewBox="0 0 22 14" aria-hidden="true"><ellipse cx="11" cy="7" rx="9.5" ry="5.5" /></svg>
                  moved the total
                </span>
                <span className={fix ? "" : "off"}><svg className="key ink" viewBox="0 0 20 18" aria-hidden="true"><path d="M2 9 L8 16 L18 2" /></svg> totals agree</span>
              </p>

              <svg
                className={`pencil${pencil?.up ? " up" : ""}`}
                viewBox="0 0 64 12" width="64" height="12" aria-hidden="true"
                style={pencil ? { transform: `translate(${pencil.x}px, ${pencil.y - 6}px) rotate(${pencil.up ? 50 : 180}deg)` } : { visibility: "hidden" }}
              >
                <path className="lead" d="M0 6 L13 0.5 V11.5 Z" />
                <path className="body" d="M13 0.5 H64 V11.5 H13 Z" />
              </svg>
            </div>

            <div className="act">
              {stage === "broken" && canSave ? (
                <button className="primary fix-saved" onClick={() => tryFix(broken!, sample.fix, SAVED, true)} disabled={!!busy}>
                  Run the fix
                </button>
              ) : stage === "broken" ? (
                <button className="primary fix-claude" onClick={() => askClaude(broken!)} disabled={!!busy}>
                  Ask Claude for a fix
                </button>
              ) : stage === "fixed" ? (
                <button className="primary" id="again" onClick={clear}>Replay</button>
              ) : (
                <button id="run" className="primary" onClick={() => check()} disabled={!!busy || (stage === "waiting" && !edited)}>
                  {edited || stage === "clean" ? "Check your query" : sample.action}
                </button>
              )}
            </div>

            <div className="says" role="status">
              {error ? (
                <p className="line" id="error">{error}</p>
              ) : busy ? (
                <p className="busy">{busy}</p>
              ) : stage === "waiting" ? (
                <p className="busy">{edited ? "Edited. Check it to fill column 1." : "DuckDB is starting in this browser."}</p>
              ) : stage === "broken" ? (
                <p className="line red">{broken!.sentence}</p>
              ) : stage === "fixed" ? (
                <>
                  <p className="line red">{broken!.sentence}</p>
                  <p className="line green">{fix!.result.reason}</p>
                </>
              ) : stage === "clean" ? (
                <p className="line quiet">No check moved the answer. The three results are listed below.</p>
              ) : null}
              {stage === "broken" && canSave && (
                <p className="more">
                  <button className="link fix-claude" onClick={() => askClaude(broken!)} disabled={!!busy}>Or ask Claude for a fix</button>
                </p>
              )}
              {note && <p className="note">{note}</p>}
              {results && !listed && <p className="note">Lines are listed only for the three saved samples and their saved fixes. Here the sheet shows the totals.</p>}
              {fix && (
                <details className="rewrite" open={!fix.lines}>
                  <summary>{fix.source}</summary>
                  <pre className="sql">{fix.sql}</pre>
                </details>
              )}
            </div>
          </section>

          <section className="paste" aria-label="The query and its tables">
            <label htmlFor="q">Paste your query here (DuckDB SQL)</label>
            <textarea
              id="q" value={query} spellCheck={false} autoCapitalize="off" autoCorrect="off"
              placeholder="SELECT ..."
              onChange={(e) => edit(e.target.value)}
              style={{ height: `calc(var(--l) * ${Math.max(4, query.split("\n").length + 1)})` }}
            />
            <button
              id="check" className="second" disabled={!!busy || !query.trim()}
              onClick={() => { check(); sheet.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }}
            >
              Check it
            </button>
            <p className="privacy">Rows stay in this browser. Only the query text and column names go to Claude, and only if you ask it for a fix.</p>
            <p className="label">{broken ? "Breaking table (one row added)" : "Starting table (sample rows saved with the page)"}</p>
            <div className="grids">
              {(broken ? broken.breakingTables! : sample.tables).map((t) => <Grid key={t.name} table={t} added={broken?.added} />)}
            </div>
          </section>

          <section className="rest">
            {results && (
              <ul className="checks" aria-label="The three checks">
                {results.map((x) => (
                  <li key={x.check} data-result={x.check} data-state={x.status}>
                    <b>{NAMES[x.check]}</b>
                    <span>{x.sentence}</span>
                    {x.status === "broken" && x.check !== active && (
                      <button className="link" onClick={() => setActive(x.check)}>Put it on the sheet</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <details className="notes">
              <summary>What leaves this browser, and what is not built yet</summary>
              <p>
                Your query runs in DuckDB inside this browser tab. No table rows leave the page. The engine downloads one
                file, its JSON extension, from extensions.duckdb.org the first time it reads a query. If you ask Claude for a fix,
                the query text and the column names and types are sent to Claude. Every fix is rerun here before it is shown.
              </p>
              <p>
                Not built yet: drafting starting rows for your own table layout, and the benchmark scoreboard. You can edit
                the query, and it runs against the sample tables above.
              </p>
              <p>
                The sample rows are made up. The lines on the sheet come from running each sample query with the total
                removed, and they are shown only when they add up to the real answer.
              </p>
            </details>
          </section>
        </div>
      </div>
    </main>
  );
}
