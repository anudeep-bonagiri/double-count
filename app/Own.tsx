"use client";
// The visitor's own tables: CSV files read in this tab, a query, and the same three checks. Nothing here is sent anywhere.
import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { browserDb, serial, TooLong } from "../lib/browser-engine";
import { CsvError, decode, MAX_BYTES, MAX_FILES, MAX_ROWS, readCsv, tableName, type CsvTable } from "../lib/csv";
import { checkOwn, explainOwn, figure, guessJoins, headline, loadOwn, one, type Choices, type Join, type Report } from "../lib/own";

const NAMES: Record<string, string> = { "fan-out": "Second row on a join", "not-in-null": "NULL inside NOT IN", "between-end": "Midnight on the end date" };
const FIXES: Record<string, string> = {
  "fan-out": "To fix it, add up the total before the join, or swap the join for WHERE EXISTS.",
  "not-in-null": "To fix it, use NOT EXISTS, or add IS NOT NULL inside the subquery.",
  "between-end": "To fix it, use >= the first day and < the day after the last.",
};
const SAMPLE_QUERY = "SELECT SUM(i.amount) AS billed\nFROM invoices i\nJOIN payments p ON p.invoice_id = i.invoice_id";
const LIMIT_MS = 60_000;
const quoted = (c: string) => (/^[A-Za-z_]\w*$/.test(c) ? c : `"${c.replace(/"/g, '""')}"`);
const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;

export default function Own() {
  const [tables, setTables] = useState<CsvTable[]>([]);
  const [joins, setJoins] = useState<Join[]>([]);
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<Choices>({});
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [pasteName, setPasteName] = useState("");
  const [pasteText, setPasteText] = useState("");
  const loaded = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  useEffect(() => { root.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }, []);

  const say = (e: unknown, now: CsvTable[]) =>
    e instanceof CsvError ? e.message
    : e instanceof TooLong ? `Stopped after ${LIMIT_MS / 1000} seconds. A join that matches too many rows can do this.`
    : explainOwn((e as Error).message, now);

  function reset() { setReport(null); setErrors([]); }

  async function load(next: CsvTable[]) {
    setJoins([]);
    loaded.current = false;
    if (next.length) {
      const found = await serial(async () => {
        const db = await browserDb();
        await loadOwn(db, next);
        loaded.current = true;
        return guessJoins(db.run, next);
      }, LIMIT_MS);
      setJoins(found);
    }
    setTables(next);
  }

  /** Adds tables to the ones already here. A file with the same name takes the old one's place. */
  async function add(read: () => Promise<{ got: CsvTable[]; bad: string[] }>) {
    reset();
    setBusy("reading your files in this tab");
    try {
      const { got, bad } = await read();
      let next = [...tables];
      for (const t of got) next = [...next.filter((x) => x.name !== t.name), t];
      if (next.length > MAX_FILES) { bad.push(`That makes ${next.length} tables. The limit is ${MAX_FILES}, so nothing was added.`); next = tables; }
      if (next !== tables && got.length) await load(next);
      if (!query.trim() && next.some((t) => t.name === "invoices") && next.some((t) => t.name === "payments")) setQuery(SAMPLE_QUERY);
      setChoices({});
      setErrors(bad);
      return next;
    } catch (e) {
      setErrors([say(e, tables)]);
    } finally {
      setBusy("");
    }
  }

  const files = (list: File[]) =>
    add(async () => {
      const got: CsvTable[] = [], bad: string[] = [];
      for (const f of list) {
        try {
          if (f.size > MAX_BYTES) throw new CsvError(`${f.name} is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${MAX_BYTES / 1048576} MB a file.`);
          got.push(readCsv(decode(new Uint8Array(await f.arrayBuffer())), f.name));
        } catch (e) { bad.push(e instanceof CsvError ? e.message : `${f.name} could not be read.`); }
      }
      return { got, bad };
    });

  async function samples() {
    const next = await add(async () => {
      const [a, b] = await Promise.all([fetch("/sample/invoices.csv"), fetch("/sample/payments.csv")]);
      return { got: [readCsv(await a.text(), "invoices.csv"), readCsv(await b.text(), "payments.csv")], bad: [] };
    });
    if (next) { setQuery(SAMPLE_QUERY); check(SAMPLE_QUERY, {}, next); }
  }

  function rename(old: string, to: string) {
    const name = tableName(to);
    if (name === old || tables.some((t) => t.name === name)) return;
    reset();
    load(tables.map((t) => (t.name === old ? { ...t, name } : t))).catch((e) => setErrors([say(e, tables)]));
  }

  async function check(q = query, picked = choices, on = tables) {
    reset();
    setBusy("running your query in this tab");
    try {
      const out = await serial(async () => {
        const db = await browserDb();
        if (!loaded.current) { await loadOwn(db, on); loaded.current = true; }
        return checkOwn(db.run, q, on, picked);
      }, LIMIT_MS);
      setReport(out);
      setTimeout(() => result.current?.scrollIntoView({ block: innerWidth < 900 ? "start" : "nearest", behavior: "smooth" }), 60);
    } catch (e) {
      if (e instanceof TooLong) loaded.current = false;
      setErrors([say(e, on)]);
    }
    setBusy("");
  }

  function choose(id: string, value: string) {
    const next = { ...choices, [id]: value };
    setChoices(next);
    check(query, next);
  }

  function drop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const list = [...e.dataTransfer.files];
    if (list.length) files(list);
  }

  const head = report ? headline(report) : null;
  const hit = head?.state === "broken" ? head.finding! : null;
  const single = report?.answer.rows.length === 1 && report.answer.columns.length === 1 ? figure(report.answer.rows[0][0]) : null;

  return (
    <section ref={root} id="own" className="desk own" aria-label="Your own tables" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <div className="desk-in">
        <div className="paste">
          <h2>Your own tables</h2>
          <label className={`drop${over ? " over" : ""}`}>
            <input type="file" id="own-files" multiple accept=".csv,.tsv,.txt,text/csv" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; if (list.length) files(list); }} />
            <b>Choose CSV files</b>
            <span>or drop up to {MAX_FILES} here. They stay in this tab.</span>
          </label>
          {!tables.length && (
            <p className="small">
              No files at hand? <button type="button" id="own-sample" className="link" onClick={samples} disabled={!!busy}>Try two sample files</button>
              <br />Or download them: <a href={`/sample/invoices.csv`} download>invoices.csv</a>, <a href={`/sample/payments.csv`} download>payments.csv</a>
            </p>
          )}
          <details className="paste-csv">
            <summary>Paste a CSV as text</summary>
            <label htmlFor="own-name">Table name</label>
            <input id="own-name" className="name" value={pasteName} placeholder="orders" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setPasteName(e.target.value)} />
            <label htmlFor="own-text">CSV, with its header line</label>
            <textarea id="own-text" className="field" rows={5} value={pasteText} spellCheck={false} placeholder={"id,customer,amount\n7,Ada,100"} onChange={(e) => setPasteText(e.target.value)} />
            <button type="button" className="link" disabled={!pasteText.trim() || !!busy} onClick={async () => {
              const ok = await add(async () => {
                if (new Blob([pasteText]).size > MAX_BYTES) throw new CsvError(`That is over ${MAX_BYTES / 1048576} MB.`);
                return { got: [readCsv(pasteText, pasteName.trim() || `table_${tables.length + 1}`)], bad: [] };
              });
              if (ok) { setPasteText(""); setPasteName(""); }
            }}>Add this table</button>
          </details>

          {tables.length > 0 && (
            <ul className="mine" aria-label="Your tables">
              {tables.map((t) => (
                <li key={t.name}>
                  <div className="mine-top">
                    <input className="name" aria-label={`Name of table ${t.name}`} defaultValue={t.name} spellCheck={false} autoCapitalize="off" autoCorrect="off" onBlur={(e) => { rename(t.name, e.target.value); e.target.value = tableName(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                    <span>{count(t.rows, "row")}</span>
                    <button type="button" className="link" aria-label={`Remove ${t.name}`} disabled={!!busy} onClick={() => { reset(); load(tables.filter((x) => x !== t)).catch((e) => setErrors([say(e, tables)])); }}>Remove</button>
                  </div>
                  <p>{t.columns.map((c) => quoted(c.name)).join(", ")}</p>
                  {t.notes.length > 0 && <p className="soft">{t.notes.slice(0, 6).join(". ")}.</p>}
                </li>
              ))}
              {joins.map((j) => (
                <li key={`${j.from.table}.${j.from.column}`} className="soft">
                  {j.from.table}.{quoted(j.from.column)} matches {j.to.table}.{quoted(j.to.column)}. {j.several ? `One ${one(j.to.table)} can have several ${j.from.table}.` : `Each ${one(j.to.table)} has at most one row in ${j.from.table}.`}
                </li>
              ))}
            </ul>
          )}

          <label htmlFor="own-q">SQL to check on them (DuckDB)</label>
          <textarea id="own-q" className="field" rows={Math.max(5, query.split("\n").length + 1)} value={query} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="SELECT ..." onChange={(e) => { setQuery(e.target.value); setReport(null); setErrors([]); setChoices({}); }} />
          <button type="button" id="own-check" className="second" disabled={!!busy || !query.trim() || !tables.length} onClick={() => check()}>Check my query</button>
          <p className="small">Nothing is uploaded and Claude is not asked. Up to {MAX_BYTES / 1048576} MB and {MAX_ROWS.toLocaleString("en-US")} rows a file. Empty cells are read as NULL.</p>
        </div>

        <div className="rows" ref={result} aria-live="polite">
          {busy && <p className="say">{busy}</p>}
          {errors.map((e) => <p key={e} className="say own-error" role="alert">{e}</p>)}
          {report && head && !busy && (
            <div className="verdict" data-state={head.state}>
              <p className="say" id="own-says">{head.text}</p>
              {hit?.before !== undefined && hit.label && <p className="label" id="own-label">{hit.label}</p>}
              {hit?.before !== undefined && (
                <div className="trio" style={{ "--len": Math.max(...[hit.before, hit.after, hit.once].map((v) => v?.length ?? 0)) } as CSSProperties}>
                  <div><span>{hit.names![0]}</span><b data-n="before">{hit.before}</b></div>
                  <div className="hot"><span>{hit.names![1]}</span><b data-n="after">{hit.after}</b></div>
                  {hit.once !== undefined && <div><span>each counted once</span><b data-n="once">{hit.once}</b></div>}
                </div>
              )}
              {hit && <p className="small">{hit.more} {FIXES[hit.check]}</p>}
              {!hit && single !== null && <p className="small">The answer is {single}.</p>}

              {(report.asks.length > 0 || report.reads.length > 0) && (
                <div className="guess">
                  <p className="label">What I worked out. Change it if it is wrong.</p>
                  {report.reads.map((r) => <p key={r}>{r}</p>)}
                  {report.asks.map((a) => (
                    <p key={a.id}>
                      <label>
                        {a.lead}{" "}
                        <select data-ask={a.id} value={a.value} disabled={!!busy} onChange={(e) => choose(a.id, e.target.value)}>
                          {a.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </label>
                    </p>
                  ))}
                </div>
              )}

              {hit?.added && (
                <div className="grid">
                  <table>
                    <caption className="grid-name">{hit.added.table}</caption>
                    <thead><tr>{hit.added.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
                    <tbody><tr className="added">{hit.added.row.map((v, i) => <td key={i}>{v === null ? "NULL" : String(v)}</td>)}</tr></tbody>
                  </table>
                  <div className="added-note">The row: {hit.added.note}. Your files are not changed.</div>
                </div>
              )}

              <ul className="checks" aria-label="The three checks on your tables">
                {report.findings.map((f, i) => (
                  <li key={i} data-own={f.check} data-state={f.status}>
                    <b>{NAMES[f.check]}</b>
                    <span>{f === head.finding && f.status === "broken" ? "Found. It is the one above." : f === head.finding && f.status === "refused" ? "No verdict, for the reason above." : f.status === "refused" ? `Not checked, because ${f.sentence}.` : f.sentence}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!report && !busy && !errors.length && (
            <p className="small idle">
              {tables.length ? "Paste the query an AI wrote for these tables, then press Check my query." : "The same three checks, on your rows. When I can't work out what a query means, I say so and give no verdict."}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
