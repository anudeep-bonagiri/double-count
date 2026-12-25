"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import Dock from "./Dock";
import { beltBoxes } from "../lib/belt";
import { browserEngine, serial } from "../lib/browser-engine";
import { answer, loadTables, runChecks, same, show, verifyFix, type Answer, type CheckResult, type FixResult, type Run, type Table, clean, explain, pick as numberIn } from "../lib/checks";
import { buildRows, footsTo, listLines, type Line } from "../lib/lines";
import { samples } from "../lib/samples";
import { sound } from "../lib/sound";

// The visitor's own tables. Fetched only when it is opened, so the dock loads as before.
const Own = dynamic(() => import("./Own"), { ssr: false });

const NAMES: Record<string, string> = {
  "fan-out": "Second row on a join",
  "not-in-null": "NULL inside NOT IN",
  "between-end": "Midnight on the end date",
};
const HEADS = ["as written", "plus one row", "the fix"];
// The wall headline for each door. The numbers are the sample's real answers, pinned by the tests.
const WALL: Record<string, string[]> = {
  "fan-out": ["This join", "turns", "$300", "into $400."],
  "not-in-null": ["One blank", "label.", "1", "becomes 0."],
  "between-end": ["Midnight", "order.", "$300", "becomes $400."],
};
const SAVED = "Hand-written fix saved with this sample";
// The line of each query that the check is about, shown reversed on the slip.
const CAUSE = /\bJOIN\b|\bNOT\s+IN\b|\bBETWEEN\b/i;

/** The SQL, printed on the dock. `mark` picks the lines to show reversed. */
function Slip({ cap, sql, mark, kind }: { cap: string; sql: string; mark: (line: string) => boolean; kind: string }) {
  return (
    <figure className={`slip ${kind}`}>
      <figcaption>{cap}</figcaption>
      <div className="slip-sql" data-sample>
        {sql.trim().split("\n").slice(0, 7).map((l, i) => <code key={i} className={mark(l) ? "cause" : ""}>{l}</code>)}
      </div>
    </figure>
  );
}

type Start = { foot: Answer; lines: Line[] | null };
type Armed = { res: CheckResult[]; listed: Record<string, Line[] | null> };
type Fix = { sql: string; source: string; result: FixResult; lines: Line[] | null };

const firstLine = (e: unknown) => (e as Error).message.split("\n")[0];

/** Loads the tables, then runs the query and times that run alone. */
async function timed(run: Run, sql: string, tables: Table[]) {
  await loadTables(run, tables);
  const t = performance.now();
  const a = await answer(run, sql);
  return { a, ms: performance.now() - t };
}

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

const Knife = ({ closed }: { closed: boolean }) => (
  <svg className="knife-art" viewBox="0 0 44 56" width="44" height="56" aria-hidden="true">
    <rect x="6" y="2" width="32" height="52" fill="#F3EFE4" />
    <rect x="15" y="8" width="14" height="8" fill="#14161A" />
    <rect x="15" y="40" width="14" height="8" fill="#14161A" />
    <g className={closed ? "lever closed" : "lever"}>
      <rect x="19" y="10" width="6" height="36" fill="#14161A" />
      <rect x="14" y="4" width="16" height="9" fill="#14161A" />
    </g>
  </svg>
);

export default function Home() {
  const [sampleId, setSampleId] = useState(samples[0].id);
  const sample = samples.find((s) => s.id === sampleId)!;
  const [query, setQuery] = useState(sample.query);
  const [start, setStart] = useState<Start | null>(null);
  const [armed, setArmed] = useState<Armed | null>(null); // the sample's own check, run when the page opens and held until the cut
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [afterLines, setAfterLines] = useState<Record<string, Line[] | null>>({});
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  const [ahead, setAhead] = useState<Record<string, Fix>>({}); // the saved fix, already rerun on the breaking table when the row went in
  const [beltOn, setBeltOn] = useState(true);
  const [soundOn, setSoundOn] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [live, setLive] = useState(false); // true once the server says Claude can be asked for a rewrite
  useEffect(() => {
    fetch("/api/rewrite").then((r) => r.json()).then((d) => setLive(d.live === true)).catch(() => {});
  }, []);
  const [ms, setMs] = useState<number | null>(null);
  const [lap, setLap] = useState(0);
  const turn = useRef(0);
  const fixing = useRef(-1); // the turn whose saved fix is already running
  const cutting = useRef(-1); // the turn whose cut is already running
  const scene = useRef<HTMLDivElement>(null);

  const [own, setOwn] = useState(false);
  useEffect(() => { if (location.hash === "#own") setOwn(true); }, []);

  const edited = query.trim() !== sample.query.trim();

  function clear() {
    turn.current++;
    setResults(null);
    setActive(null);
    setAfterLines({});
    setFixes({});
    setAhead({});
    setNotes({});
    setError("");
    setLap((n) => n + 1);
  }

  // The query as written, on the saved rows, run for real when the page opens. Nothing rolls before this answers.
  // The sample's check runs here too, so the page knows which carton the check cuts. Its result waits for the cut.
  useEffect(() => {
    if (edited) return;
    let live = true;
    setStart(null);
    setArmed(null);
    (async () => {
      try {
        const s = await serial(async () => {
          const run = await browserEngine();
          const first = await timed(run, sample.query, sample.tables);
          const l = await listLines(run, sample.lines, sample.tables);
          const res = await runChecks(run, sample.query, sample.tables);
          const listed: Record<string, Line[] | null> = {};
          for (const r of res) {
            if (r.status !== "broken") continue;
            const a = await listLines(run, sample.lines, r.breakingTables!);
            listed[r.check] = footsTo(a, r.after!) ? a : null;
          }
          return { start: { foot: first.a, lines: footsTo(l, first.a) ? l : null }, ms: first.ms, armed: { res, listed } };
        });
        if (!live) return;
        setStart(s.start);
        setArmed(s.armed);
        setMs(s.ms);
      } catch (e) {
        if (live) setError(`DuckDB could not run this query: ${firstLine(e)}`);
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, edited]);

  function pick(id: typeof sampleId) {
    clear();
    // Another sample: nothing from the last one stays armed while its first run is on the way.
    if (id !== sampleId || edited) { setStart(null); setArmed(null); setMs(null); }
    setSampleId(id);
    setQuery(samples.find((x) => x.id === id)!.query);
  }

  function edit(text: string) {
    clear();
    setQuery(text);
    if (text.trim() !== sample.query.trim()) { setStart(null); setArmed(null); setMs(null); }
  }

  // The cut. The one row goes into the table and the query as written runs again, here, timed.
  // The saved rewrite runs on the same table in the same breath, so the second window can show its real answer beside the first.
  async function cut(again = false) {
    const hit = armed?.res.find((x) => x.status === "broken");
    if (!armed || !hit || (results && !again) || cutting.current === turn.current) return;
    const mine = (cutting.current = turn.current);
    try {
      const out = await serial(async () => {
        const run = await browserEngine();
        const first = await timed(run, query, hit.breakingTables!);
        let saved: Fix | null = null;
        if (hit.check === sample.id) {
          const result = await verifyFix(run, query, sample.fix, sample.tables, hit.breakingTables!, hit);
          if (result.holds) {
            const l = await listLines(run, sample.fixLines, hit.breakingTables!);
            saved = { sql: sample.fix, source: SAVED, result, lines: footsTo(l, result.onBreaking!) ? l : null };
          }
        }
        return { ...first, saved };
      });
      if (mine !== turn.current) return;
      if (!same(out.a, hit.after!)) { setError("The rerun did not match the check, so nothing is shown."); return; }
      if (out.saved) setAhead({ [hit.check]: out.saved });
      setMs(out.ms);
      setResults(armed.res);
      setAfterLines(armed.listed);
      setActive(hit.check);
    } catch (e) {
      if (mine === turn.current) setError(`DuckDB could not run this query: ${firstLine(e)}`);
    }
  }

  // The carton goes back whole and the same cut runs again: the row goes in and the query reruns.
  function replay() {
    clear();
    cut(true);
  }

  // The desk: any query, checked against the sample tables.
  async function check() {
    clear();
    const mine = turn.current;
    setBusy("running your query in this tab");
    try {
      const out = await serial(async () => {
        const run = await browserEngine();
        const first = await timed(run, query, sample.tables);
        const res = await runChecks(run, query, sample.tables);
        const listed: Record<string, Line[] | null> = {};
        let lines: Line[] | null = null;
        if (!edited) {
          const l = await listLines(run, sample.lines, sample.tables);
          lines = footsTo(l, first.a) ? l : null;
          for (const r of res) {
            if (r.status !== "broken") continue;
            const a = await listLines(run, sample.lines, r.breakingTables!);
            listed[r.check] = footsTo(a, r.after!) ? a : null;
          }
        }
        return { start: { foot: first.a, lines }, res, listed, ms: first.ms };
      });
      if (mine !== turn.current) return;
      setStart(out.start);
      setMs(out.ms);
      setResults(out.res);
      setAfterLines(out.listed);
      setActive((out.res.find((r) => r.status === "broken") ?? out.res[0]).check);
    } catch (err) {
      if (mine === turn.current) setError(explain((err as Error).message, sample.tables));
    }
    setBusy("");
  }

  /** Runs a fix where the query broke. Returns why it was turned down, or nothing if it is on show. */
  async function tryFix(r: CheckResult, sql: string, source: string, saved: boolean): Promise<string | undefined> {
    const mine = turn.current;
    if (saved) {
      if (fixing.current === mine) return;
      fixing.current = mine;
    }
    const out = await serial(async () => {
      const run = await browserEngine();
      const result = await verifyFix(run, query, sql, sample.tables, r.breakingTables!, r);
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
      return out.result.reason;
    }
  }

  async function askClaude(r: CheckResult) {
    setBusy("asking Claude for a rewrite");
    try {
      const layout = sample.tables
        .map((t) => `${t.name}(${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")})`)
        .join("\n");
      // A rewrite that does not hold goes back once with the reason. The second answer is final.
      let tried: string | undefined, why: string | undefined;
      for (let go = 0; go < 2; go++) {
        const res = await fetch("/api/rewrite", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: clean(query), layout, check: r.check, column: r.cell?.name, tried, why }),
        });
        const data = (await res.json()) as { sql?: string; model?: string; error?: string };
        if (!res.ok || !data.sql) { setNotes((n) => ({ ...n, [r.check]: data.error ?? "Claude did not answer." })); break; }
        why = await tryFix(r, data.sql, `Claude's rewrite (${data.model})`, false);
        if (!why) break;
        tried = data.sql;
        if (go === 0) { setNotes((n) => ({ ...n, [r.check]: "" })); setBusy("that fix failed, asking again"); }
      }
    } catch {
      setNotes((n) => ({ ...n, [r.check]: "Claude could not be asked just now." }));
    }
    setBusy("");
  }

  // From the last fix to the desk: the paste box.
  function toPaste() {
    const q = document.getElementById("q") as HTMLTextAreaElement | null;
    q?.scrollIntoView({ block: "center", behavior: "smooth" });
    q?.focus({ preventScroll: true });
    q?.select();
  }

  const r = results?.find((x) => x.check === active) ?? null;
  const broken = r?.status === "broken" ? r : null;
  const fix = broken ? fixes[broken.check] : undefined;
  const early = broken && !fix ? ahead[broken.check] : undefined;
  const stage = !start ? "waiting" : !results ? "ready" : !broken ? "clean" : fix ? "fixed" : "broken";
  const cell = broken?.cell; // which number moved, when the answer holds more than one
  const money = !edited && sample.money;
  const canSave = !!broken && !edited && broken.check === sample.id;

  const c2 = broken ? afterLines[broken.check] ?? null : null;
  const rows = buildRows(start?.lines ?? null, c2, fix?.lines ?? null);
  const feet = [figure(start?.foot, money), broken ? figure(broken.after, money) : "", fix ? figure(fix.result.onBreaking, money) : ""];
  const listed = !!start?.lines && (!broken || !!c2) && (!fix || !!fix.lines);
  const note = (broken && notes[broken.check]) || "";

  // The belt: one carton per listed line, for the run the dock is showing.
  const boxes = !start ? null : beltBoxes(stage === "fixed" ? "fixed" : stage === "broken" ? "broken" : "ready", start.lines, c2, fix?.lines ?? null);
  // The carton the check cuts: the one on the belt that its added row repeats.
  const hit = armed?.res.find((x) => x.status === "broken");
  const cutId = (() => {
    if (stage !== "ready" || !hit || !start?.lines) return null;
    const next = beltBoxes("broken", start.lines, armed!.listed[hit.check] ?? null, null);
    const half = next?.find((b) => b.added && b.again);
    return half ? boxes?.find((b) => b.key === half.key)?.id ?? null : null;
  })();
  const measure = cell ? `${cell.name}${cell.key ? `, ${cell.key}` : ""}` : /\b(?:SUM|COUNT|AVG|MIN|MAX)\s*\([^()]*\)/i.exec(query)?.[0] ?? "your query";
  const plateNote = busy || (note.includes("could not be asked") ? "Claude could not be asked" : "") || (stage === "waiting" && edited && !error ? "Press Run my query" : "");
  const next = samples[samples.findIndex((x) => x.id === sampleId) + 1];
  // The query, posted on the wall on a laptop and on the floor under the belt on a phone.
  const slips = (
    <div className="slips">
      <Slip kind="asked" cap={edited ? "Your query, run in this tab" : "The query"} sql={clean(query)} mark={(l) => CAUSE.test(l)} />
      {fix && <Slip kind="fix" cap={`Fixed: ${fix.source}, rerun here`} sql={fix.sql} mark={(l) => !query.split("\n").some((q) => q.trim() === l.trim())} />}
    </div>
  );

  return (
    <main data-stage={stage}>
      <div ref={scene} className="work" data-check={r?.check ?? sample.id} data-status={r?.status ?? "not-run"}>
        <Dock
          runKey={`${sampleId}:${lap}`}
          stage={stage}
          boxes={boxes}
          money={money}
          before={start ? numberIn(start.foot, cell) : ""}
          written={broken ? numberIn(broken.after!, cell) : start ? show(start.foot) : ""}
          fixed={fix ? numberIn(fix.result.onBreaking!, cell) : early ? numberIn(early.result.onBreaking!, cell) : ""}
          measure={measure}
          note={plateNote}
          onReplay={stage === "broken" && !edited && armed ? replay : null}
          beltOn={beltOn}
          onBelt={setBeltOn}
          soundOn={soundOn}
          cutId={cutId}
          cutLabel={sample.action}
          refuse={sample.refuse}
          onCut={() => cut()}
          sayNow={!!error || stage === "clean" || (!!note && stage === "broken")}
          wall={
            <>
              <p className="brand">Double Count</p>
              <h1>{(edited ? ["Does your", "query", "count", "wrong?"] : WALL[sampleId]).flatMap((w, i) => [<span key={i}>{w}</span>, " "])}</h1>
              <p className="hook">
                <b>Finds AI-written SQL that counts wrong.</b>{" "}
                {edited && stage === "waiting" && !error && "Press Run my query below."}
              </p>
              {slips}
            </>
          }
          sign={
            error ? <p className="line" id="error">{error}</p>
            : stage === "clean" ? (
              <p className="line quiet">
                {results!.every((x) => x.status === "not-applicable")
                  ? "None of the three checks applies to this query. See why at the desk below."
                  : "No check moved the answer. The three results are at the desk below."}
              </p>
            )
            : broken ? (
              <>
                <p className={`line red${broken.sentence.length > 62 ? " long" : ""}`}>{broken.sentence}</p>
                {note && <p className="note">{note}</p>}
              </>
            ) : null
          }
          fixHint={stage === "clean" ? "" : stage === "broken" ? (early || !(canSave || live) ? "" : "press the button") : cutId ? "cut a box to compare" : "add the row to compare"}
          signBack={fix ? <p className="line green">{fix.result.reason}</p> : null}
        >
          <div className="levers">
            {stage === "ready" && hit && !edited && (
              <button type="button" id={cutId ? "cut" : "run"} className="main-btn" onClick={() => cut()}>{cutId ? "Cut order 7" : sample.action}</button>
            )}
            {stage === "waiting" && !edited && sampleId === "fan-out" && !error && (
              <button type="button" className="main-btn" disabled>Cut order 7</button>
            )}
            {stage === "broken" && (canSave || live) && (
              <button
                type="button"
                className={`main-btn knife ${canSave ? "fix-saved" : "fix-claude"}`}
                disabled={!!busy}
                onClick={() => (canSave ? tryFix(broken!, sample.fix, SAVED, true) : askClaude(broken!))}
              >
                <Knife closed={false} />
                <span>{canSave ? "See the fix" : "Ask Claude for a fix"}</span>
              </button>
            )}
            {stage === "fixed" && !edited && (
              next
                ? <button type="button" id="next" className="main-btn" onClick={() => pick(next.id)}>Next: {next.link}</button>
                : <button type="button" id="next" className="main-btn" onClick={toPaste}>Paste your own SQL</button>
            )}
            {(stage === "broken" || stage === "fixed" || stage === "clean") && (
              <button type="button" id="again" className="quiet-btn" onClick={clear}>Start over</button>
            )}
          </div>
          {slips}
        </Dock>
      </div>

      <section className="desk" aria-label="The dispatch desk">
        <div className="desk-in">
          <div className="paste">
            <h2>Paste your own SQL</h2>
            <div className="switches">
              <button className="rocker" aria-pressed={beltOn} onClick={() => setBeltOn(!beltOn)}><i /><span>belt <b>{beltOn ? "on" : "off"}</b></span></button>
              <button className="rocker" aria-pressed={soundOn} onClick={() => { sound.set(!soundOn); setSoundOn(!soundOn); }}><i /><span>sound <b>{soundOn ? "on" : "off"}</b></span></button>
              {ms !== null && <p className="took">Last run of the query: {ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms, measured in this tab.</p>}
            </div>
            <label htmlFor="q">SQL an AI wrote for you (DuckDB)</label>
            <p className="tables" id="tables">
              Tables here: {sample.tables.map((t) => `${t.name}(${t.columns.map((c) => c.name).join(", ")})`).join(", ")}
            </p>
            <textarea
              id="q" aria-describedby="tables" value={query} spellCheck={false} autoCapitalize="off" autoCorrect="off"
              placeholder="SELECT ..."
              onChange={(e) => edit(e.target.value)}
              rows={Math.max(4, query.split("\n").length + 1)}
            />
            <button
              id="check" className="second" disabled={!!busy || !query.trim()}
              onClick={() => { check(); scene.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }}
            >
              Run my query
            </button>
            <p className="small">
              It runs in this tab, on the sample tables.
              {live && " Asking Claude for a rewrite sends only the query text and column names."}
            </p>
            <p className="more">
              <button type="button" id="own-open" className="link" onClick={() => { setOwn(true); document.getElementById("own")?.scrollIntoView({ block: "start", behavior: "smooth" }); }}>Use your own tables</button>
            </p>
            {stage === "broken" && live && (
              <p className="more">
                <button className="link fix-claude" onClick={() => askClaude(broken!)} disabled={!!busy}>
                  {canSave ? "Or ask Claude for a rewrite" : "Ask Claude for a rewrite"}
                </button>
              </p>
            )}
            {fix && (
              <details className="rewrite" open={!fix.lines}>
                <summary>{fix.source}</summary>
                <pre className="sql">{fix.sql}</pre>
              </details>
            )}
          </div>

          <div className="rows">
            <nav className="doors" aria-label="Sample queries">
              <p className="doors-h">Three queries that miscount</p>
              {samples.map((s, i) => (
                <button type="button" key={s.id} className="door" aria-pressed={s.id === sampleId} title={s.label} onClick={() => { pick(s.id); scene.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }}>
                  <b>{i + 1}</b><span>{s.link}</span>
                </button>
              ))}
            </nav>
            <details className="show-rows">
              <summary>Show the rows</summary>
              <table className="sheet">
                <caption className="sr">The rows the query added, one per line, in three runs: as written, with one row added, and with the fix.</caption>
                <thead>
                  <tr>
                    <th scope="col" className="what">{edited ? "your query" : sample.what}</th>
                    {HEADS.map((h) => <th key={h} scope="col" className="m">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => {
                    const marked = !!c2 && (row.c[0] === null) !== (row.c[1] === null);
                    return (
                      <tr key={i} className={marked ? "marked" : ""}>
                        <th scope="row" className="what">{row.key}{row.detail ? <span> {row.detail}</span> : null}</th>
                        {row.c.map((v, j) => (
                          <td key={j} className="m">
                            {amount(v, money)}
                            {marked && j === 1 && <><i className="dot" aria-hidden="true" /><span className="sr">{v === null ? "missing here" : "counted again"}</span></>}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" className="what">total</th>
                    <td className="m"><b className="before">{feet[0]}</b></td>
                    <td className="m">{broken && <b className="after bad">{feet[1]}</b>}</td>
                    <td className="m">{fix && <b className="fixed good">{feet[2]}</b>}</td>
                  </tr>
                </tfoot>
              </table>
              {results && !listed && <p className="small">The rows behind each total are listed only for the three samples.</p>}
              <p className="label">{broken ? "Breaking table (one row added)" : "Starting table (sample rows saved with the page, made up)"}</p>
              <div className="grids">
                {(broken ? broken.breakingTables! : sample.tables).map((t) => <Grid key={t.name} table={t} added={broken?.added} />)}
              </div>
            </details>

            {results && (
              <ul className="checks" aria-label="The three checks">
                {results.map((x) => (
                  <li key={x.check} data-result={x.check} data-state={x.status}>
                    <b>{NAMES[x.check]}</b>
                    <span>{x.sentence}</span>
                    {x.status === "broken" && x.check !== active && (
                      <button className="link" onClick={() => setActive(x.check)}>Put it on the belt</button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <details className="notes">
              <summary>Privacy and limits</summary>
              <p>
                Your query runs in DuckDB inside this browser tab. No table rows leave the page, and
                the engine and its parts come from this site. If you ask Claude for a rewrite,
                the query text and the column names and types are sent to Claude. Every fix is rerun here before it is shown,
                once on the table that broke and once with every amount the same.
              </p>
              <p>
                On 16 everyday queries in the tests, 10 of them wrong, the join check caught all 10 and flagged none of the 6
                right ones. I wrote the queries myself.
              </p>
              <p>
                The box above runs on the sample tables. "Use your own tables" reads your CSV files in this tab and checks a query on them.
                Nothing about them is sent anywhere, and Claude is not asked. Only order 7 can be cut. When the page opens the cut
                plays once by itself: the row is added and the query reruns before the counter moves.
              </p>
              <p>
                The sample rows are made up. The boxes on the belt come from running each sample query with the total
                removed, and they are drawn only when they add up to the real answer. The time at the top of this desk is
                the last run of the query, measured in this tab.
              </p>
            </details>
          </div>
        </div>
      </section>
      {own && <Own />}
    </main>
  );
}
