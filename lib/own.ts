// The three checks on a visitor's own tables. Same idea and same parser as checks.ts, with one difference: these tables
// are real, so nothing is assumed about them. An alarm needs two proofs from the visitor's own rows: the join really does
// repeat a row that a total adds up, and one more row like it moves that total. Anything short of that is said in words.
import { answer, betweenTargets, cap, clean, ident, notInTargets, parse, singular, times, walk, type Answer, type Cell, type CheckName, type Node, type Ref, type Run, type Table } from "./checks";
import type { CsvTable } from "./csv";

export type Engine = { run: Run; put: (name: string, text: string) => Promise<void> };
/** Something worked out from the data that the visitor may know better. `value` is the current reading. */
export type Ask = { id: string; lead: string; options: { value: string; label: string }[]; value: string };
export type Finding = {
  check: CheckName;
  status: "broken" | "holds" | "refused" | "not-applicable";
  sentence: string;
  more?: string;
  label?: string; // the total that moved, and its group
  names?: [string, string]; // what the two numbers are
  before?: string;
  after?: string;
  once?: string; // the same total with each row counted once
  added?: { table: string; columns: string[]; row: Cell[]; note: string };
};
export type Report = { answer: Answer; findings: Finding[]; reads: string[]; asks: Ask[] };
export type Choices = Record<string, string>;
const MAX_ANSWER = 20_000;

/** A reason not to judge the query. It always finishes "I can't check this one, because ...". */
class Refuse extends Error {}

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
/** One spelling for a name: OrderID, order-id and "Order ID" are all order_id. */
const flat = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
export const figure = (v: string | null | undefined): string => {
  if (v === null || v === undefined) return "NULL";
  if (!/^-?\d+(\.\d+)?$/.test(v)) return v;
  const [whole, part] = (/\.0$/.test(v) ? v.slice(0, -2) : /\.\d{7,}$/.test(v) ? String(Number(Number(v).toFixed(4))) : v).split(".");
  return whole.replace(/\B(?=(\d{3})+$)/g, ",") + (part ? `.${part}` : "");
};
const number = (v: string | null) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
/** Two values are the same if they only differ in the last digits of a float. */
const close = (a: string | null, b: string | null) => {
  if (a === b) return true;
  const x = number(a), y = number(b);
  return x !== null && y !== null && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
};
const settle = (a: Answer) => a.rows.map((r) => JSON.stringify(r.map((v) => (v !== null && /^-?\d+\.\d+(e[-+]\d+)?$/i.test(v) ? Number(v).toPrecision(10) : v)))).sort().join("\n");
const alike = (a: Answer, b: Answer) => settle(a) === settle(b);
const plural = (table: string) => /[^s]s$/i.test(table) && !/(us|is)$/i.test(table);
/** One row of a table, in words: invoices gives invoice, order_items gives order item. */
export const one = (table: string) => (!plural(table) ? `${table} row` : /(sses|shes|ches|xes)$/i.test(table) ? table.slice(0, -2) : singular(table)).replace(/_/g, " ");
const many = (n: number, table: string) => (plural(table) ? `${n.toLocaleString("en-US")} ${table.replace(/_/g, " ")}` : `${n.toLocaleString("en-US")} rows in ${table}`);

// ---------- the tables ----------

/** Runs in a database of its own, so a query never reads the page's sample tables by mistake. */
async function inOwn<T>(run: Run, fn: () => Promise<T>): Promise<T> {
  const home = (await run("SELECT current_database()")).rows[0][0]!;
  await run("ATTACH IF NOT EXISTS ':memory:' AS own_tables");
  await run("USE own_tables");
  try { return await fn(); } finally { await run(`USE ${ident(home)}`); }
}

export async function loadOwn(engine: Engine, tables: CsvTable[]): Promise<void> {
  await inOwn(engine.run, async () => {
    const old = await engine.run("SELECT table_name FROM duckdb_tables() WHERE database_name = 'own_tables'");
    for (const [name] of old.rows) await engine.run(`DROP TABLE ${ident(name!)}`);
    for (const [i, t] of tables.entries()) {
      const file = `own_${i}.csv`;
      await engine.put(file, t.text);
      const cols = t.columns.map((c) => `${lit(c.name)}: ${lit(c.type)}`).join(", ");
      await engine.run(`CREATE TABLE ${ident(t.name)} AS SELECT * FROM read_csv('${file}', header = false, auto_detect = false, delim = ',', quote = '"', escape = '"', nullstr = '', columns = {${cols}})`);
      await engine.put(file, "");
      const n = Number((await engine.run(`SELECT count(*) FROM ${ident(t.name)}`)).rows[0][0]);
      if (n !== t.rows) throw new Error(`${t.name}: ${n} of ${t.rows} rows loaded`);
    }
  });
}

/** What the data says about a table, looked up once per question. */
class Facts {
  private seen = new Map<string, unknown>();
  constructor(private run: Run, readonly tables: Table[]) {}
  table = (name: string) => this.tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  private async once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (!this.seen.has(key)) this.seen.set(key, await fn());
    return this.seen.get(key) as T;
  }
  private counts = (table: string, col: string) =>
    this.once(`u:${table}.${col}`, async () => (await this.run(`SELECT count(*)::VARCHAR, count(${ident(col)})::VARCHAR, count(DISTINCT ${ident(col)})::VARCHAR FROM ${ident(table)}`)).rows[0]);
  /** No value appears twice. Empty cells do not count as a value. */
  unique = async (table: string, col: string) => { const [, filled, different] = await this.counts(table, col); return filled === different; };
  /** The column that names one row of this table: no repeats, no blanks, and called like an id. */
  key = (table: string) =>
    this.once(`k:${table}`, async () => {
      const t = this.table(table)!;
      const mine = [flat(singular(t.name)), flat(t.name)];
      const others = this.tables.filter((o) => o !== t).flatMap((o) => [flat(singular(o.name)), flat(o.name)]);
      const ID = /^(?:(.+)_)?(id|no|number|num|code|key|ref|sku|uuid|guid)$/;
      const rank = (c: string) => {
        if (mine.some((t) => flat(c) === `${t}id`)) return 1;
        const m = ID.exec(flat(c));
        if (!m) return 9;
        if (!m[1]) return m[2] === "id" ? 0 : 2;
        return mine.includes(m[1]) ? 1 : others.includes(m[1]) ? 9 : 3;
      };
      for (const c of [...t.columns].filter((x) => rank(x.name) < 9).sort((a, b) => rank(a.name) - rank(b.name)))
        if ((await this.counts(t.name, c.name)).every((n, _, all) => n === all[0])) return c.name;
      return null;
    });
}

// ---------- reading the query ----------

type Source = { alias: string; table?: string; sub?: Scope; cols: string[]; silent?: boolean };
type Scope = { node: Node; ctes: Map<string, { entry: Node; seen: Map<string, unknown> }>; sources: Source[]; hidden: Set<string>; links: [At, At][] };
type At = { source: Source; column: string };
type Out = { name: string; expr: Node; scope: Scope };
type Ctes = Scope["ctes"];

const colRef = (alias: string, name: string): Node => ({ class: "COLUMN_REF", type: "COLUMN_REF", alias: "", column_names: [alias, name] });
const call = (name: string, children: Node[]): Node => ({ class: "FUNCTION", type: "FUNCTION", alias: "", function_name: name, schema: "", children, filter: null, order_bys: { type: "ORDER_MODIFIER", orders: [] }, distinct: false, is_operator: false, export_state: false, catalog: "" });
const fnOf = (n: Node) => (n.class === "FUNCTION" || n.class === "WINDOW" ? String(n.function_name ?? "").toLowerCase() : "");
const TOTALS = ["sum", "count", "avg", "mean", "count_star", "fsum", "kahan_sum", "sumkahan", "favg"];
const OTHERS = /^(min|max|median|mode|quantile.*|stddev.*|var.*|string_agg|group_concat|listagg|list|array_agg|first|last|any_value|arbitrary|arg_.*|.*_by|bool_.*|bit_.*|histogram|approx_.*|product|corr|covar.*|regr_.*|entropy|kurtosis.*|skewness|mad)$/;
const list = (x: unknown): Node[] => (Array.isArray(x) ? (x as Node[]) : []);

function build(node: Node, outer: Ctes, facts: Facts): Scope {
  if (node.type === "SET_OPERATION_NODE") throw new Refuse("it stacks results with UNION, and I only follow one SELECT at a time");
  if (node.type !== "SELECT_NODE") throw new Refuse("it uses a kind of query I don't follow yet");
  const ctes: Ctes = new Map(outer);
  for (const e of list((node.cte_map as Node | undefined)?.map)) ctes.set(String(e.key).toLowerCase(), { entry: e, seen: new Map(ctes) });
  const scope: Scope = { node, ctes, sources: [], hidden: new Set(), links: [] };

  const from = (f: Node | null | undefined, silent = false): Source[] => {
    if (!f || f.type === "EMPTY") return [];
    if (f.sample) throw new Refuse("it reads a random sample");
    if (f.type === "BASE_TABLE") {
      const name = String(f.table_name), alias = String(f.alias || name);
      const cte = ctes.get(name.toLowerCase());
      let s: Source;
      if (cte) {
        const v = cte.entry.value as Node;
        const sub = build((v.query as Node).node as Node, cte.seen as Ctes, facts);
        s = { alias, sub, cols: outputs(sub, v.aliases as string[]).map((o) => o.name), silent };
      } else {
        const t = facts.table(name);
        if (!t) throw new Refuse(`there is no table called ${name} here. The tables are ${facts.tables.map((x) => x.name).join(", ")}`);
        s = { alias, table: t.name, cols: t.columns.map((c) => c.name), silent };
      }
      if (list(f.column_name_alias).length) throw new Refuse("it renames the columns of a table in its FROM");
      scope.sources.push(s);
      return [s];
    }
    if (f.type === "SUBQUERY") {
      const sub = build((f.subquery as Node).node as Node, ctes, facts);
      const s: Source = { alias: String(f.alias || "unnamed_subquery"), sub, cols: outputs(sub, f.column_name_alias as unknown as string[]).map((o) => o.name), silent };
      scope.sources.push(s);
      return [s];
    }
    if (f.type === "JOIN") {
      const half = /SEMI|ANTI/.test(String(f.join_type));
      const left = from(f.left as Node, silent), right = from(f.right as Node, silent || half);
      let using = (f.using_columns as string[] | undefined) ?? [];
      const owns = (s: Source, c: string) => s.cols.some((x) => x.toLowerCase() === c.toLowerCase());
      if (f.ref_type === "NATURAL") using = right.flatMap((r) => r.cols).filter((c) => left.some((l) => owns(l, c)));
      for (const c of using) {
        const l = left.find((s) => owns(s, c)), r = right.find((s) => owns(s, c));
        if (l && r) { scope.links.push([{ source: l, column: c }, { source: r, column: c }]); scope.hidden.add(`${r.alias}.${c}`.toLowerCase()); }
      }
      return [...left, ...right];
    }
    throw new Refuse("it reads from something that is not one of your tables");
  };
  from(node.from_table as Node);

  // Equal columns joined by AND, in ON or in WHERE.
  const equals = (c: Node | null | undefined) => {
    if (!c) return;
    if (c.type === "CONJUNCTION_AND") return list(c.children).forEach(equals);
    if (c.type !== "COMPARE_EQUAL") return;
    const a = at(scope, c.left as Node), b = at(scope, c.right as Node);
    if (a && b && a.source !== b.source) scope.links.push([a, b]);
  };
  const conditions = (f: Node | null | undefined) => {
    if (f?.type !== "JOIN") return;
    conditions(f.left as Node);
    conditions(f.right as Node);
    equals(f.condition as Node);
  };
  conditions(node.from_table as Node);
  equals(node.where_clause as Node);
  return scope;
}

/** The source and column a reference points at in this SELECT. */
function at(scope: Scope, n: Node | null | undefined): At | null {
  if (n?.class === "CAST") return at(scope, n.child as Node);
  if (n?.class !== "COLUMN_REF") return null;
  const names = n.column_names as string[];
  const want = names[names.length - 1].toLowerCase();
  const pool = names.length > 1 ? scope.sources.filter((s) => s.alias.toLowerCase() === names[names.length - 2].toLowerCase()) : scope.sources;
  const hits = pool.flatMap((source) => source.cols.filter((c) => c.toLowerCase() === want && (names.length > 1 || !scope.hidden.has(`${source.alias}.${c}`.toLowerCase()))).map((column) => ({ source, column })));
  return hits.length === 1 ? hits[0] : null;
}

/** The columns a SELECT gives back, with every * written out. */
function outputs(scope: Scope, rename: string[] = []): Out[] {
  const out = list(scope.node.select_list).flatMap((item): Out[] => {
    if (item.class !== "STAR") {
      const names = item.column_names as string[] | undefined;
      return [{ name: String(item.alias || (names ? names[names.length - 1] : "")), expr: item, scope }];
    }
    if (list(item.exclude_list).length || list(item.replace_list).length || list(item.rename_list).length || list(item.qualified_exclude_list).length || item.expr || item.columns)
      throw new Refuse("it changes the columns inside a *");
    const only = String(item.relation_name ?? "").toLowerCase();
    return scope.sources.filter((s) => !s.silent && (!only || s.alias.toLowerCase() === only)).flatMap((s) =>
      s.cols.filter((c) => only || !scope.hidden.has(`${s.alias}.${c}`.toLowerCase())).map((c) => ({ name: c, expr: colRef(s.alias, c), scope })));
  });
  return out.map((o, i) => (rename?.[i] ? { ...o, name: rename[i] } : o));
}

type Total = { fn: string; node: Node; scope: Scope; name: string; over?: Node[] }; // over: the PARTITION BY of a window total
type Item = { totals: Total[]; distinct: Total[]; window: boolean; other: boolean };

/** Every SUM, COUNT and AVG behind one column of the answer, followed through WITH and subqueries. */
function behind(out: Out, facts: Facts, acc: Item = { totals: [], distinct: [], window: false, other: false }): Item {
  const { scope } = out;
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    const n = x as Node, fn = fnOf(n);
    if (n.class === "WINDOW") {
      let nested = false;
      walk(n.children, (c) => { if (c.class === "FUNCTION" && (TOTALS.includes(fnOf(c)) || OTHERS.test(fnOf(c)))) nested = true; });
      if (!nested && (fn === "sum" || fn === "avg") && !n.distinct && !n.filter_expr && !list(scope.node.group_expressions).length) acc.totals.push({ fn, node: n, scope, name: out.name, over: list(n.partitions) });
      else if (!nested && (TOTALS.includes(fn) || /AGGREGATE/.test(String(n.type)))) acc.window = true;
      else if (!nested) acc.other = true;
      return visit(n.children);
    }
    if (n.class === "SUBQUERY") {
      if (n.subquery_type !== "SCALAR") { acc.other = true; return; }
      const sub = build((n.subquery as Node).node as Node, scope.ctes, facts);
      return outputs(sub).forEach((o) => behind({ ...o, name: out.name }, facts, acc));
    }
    if (n.class === "FUNCTION" && TOTALS.includes(fn)) {
      const t = { fn: /count/.test(fn) ? "count" : /avg|mean/.test(fn) ? "avg" : "sum", node: n, scope, name: out.name };
      const kept = n.distinct ? acc.distinct : acc.totals;
      if (!kept.some((k) => k.node === n)) kept.push(t);
    } else if (n.class === "FUNCTION" && OTHERS.test(fn)) acc.other = true;
    if (n.class === "COLUMN_REF") {
      const a = at(scope, n);
      const names = n.column_names as string[];
      if (a?.source.sub) {
        const o = outputs(a.source.sub).find((_, i) => a.source.cols[i] === a.column);
        if (o) behind({ ...o, name: out.name || o.name }, facts, acc);
      } else if (!a && names.length === 1) {
        const same = list(scope.node.select_list).find((i) => i !== out.expr && String(i.alias ?? "").toLowerCase() === names[0].toLowerCase());
        if (same) visit(same);
      }
      return;
    }
    for (const [k, v] of Object.entries(n)) if (k !== "alias" && v && typeof v === "object") visit(v);
  };
  visit(out.expr);
  return acc;
}

/** What one GROUP BY row stands for, as expressions. */
function groupsOf(scope: Scope): Node[] {
  const items = list(scope.node.select_list);
  const hasTotal = (n: Node) => { let hit = false; walk(n, (x) => { if (x.class === "FUNCTION" && (TOTALS.includes(fnOf(x)) || OTHERS.test(fnOf(x)))) hit = true; }); return hit; };
  if (String(scope.node.aggregate_handling) !== "STANDARD_HANDLING") return items.filter((i) => !hasTotal(i));
  if ((scope.node.group_sets as unknown[] | undefined)?.length! > 1) throw new Refuse("it groups several ways at once (ROLLUP, CUBE or GROUPING SETS)");
  return list(scope.node.group_expressions).map((g) => {
    const v = (g.value as Node | undefined)?.value;
    if (g.class === "CONSTANT" && typeof v === "number") {
      if (items.some((i) => i.class === "STAR") || !items[v - 1]) throw new Refuse("I can't tell what it groups by");
      return items[v - 1];
    }
    const names = g.column_names as string[] | undefined;
    if (names?.length === 1 && !at(scope, g)) return items.find((i) => String(i.alias ?? "").toLowerCase() === names[0].toLowerCase()) ?? g;
    return g;
  });
}

const plain = (scope: Scope) =>
  !list(scope.node.group_expressions).length && !list(scope.node.modifiers).length && !scope.node.having && !scope.node.qualify && String(scope.node.aggregate_handling) === "STANDARD_HANDLING" &&
  !list(scope.node.select_list).some((i) => { let hit = false; walk(i, (x) => { if (x.class === "WINDOW" || (x.class === "FUNCTION" && (TOTALS.includes(fnOf(x)) || OTHERS.test(fnOf(x))))) hit = true; }); return hit; });

/** A plain SELECT over one table, however deep: the table its rows are. */
function baseOf(s: Source): { table: string; column: (c: string) => string | null } | null {
  if (s.table) return { table: s.table, column: (c) => c };
  const sub = s.sub!;
  if (!plain(sub) || sub.sources.filter((x) => !x.silent).length !== 1) return null;
  const inner = sub.sources.find((x) => !x.silent)!;
  const deeper = baseOf(inner);
  if (!deeper) return null;
  const outs = outputs(sub);
  return { table: deeper.table, column: (c) => { const o = outs[s.cols.indexOf(c)]; const a = o && at(sub, o.expr); return a ? deeper.column(a.column) : null; } };
}
const tablesIn = (s: Source): string[] => (s.table ? [s.table] : s.sub!.sources.flatMap(tablesIn));

/** The references that make up a value: for CASE, what it returns and not what it tests. */
function valueRefs(n: unknown, out: Node[] = [], tests: Node[] = []): { refs: Node[]; tests: Node[] } {
  if (Array.isArray(n)) n.forEach((x) => valueRefs(x, out, tests));
  else if (n && typeof n === "object") {
    const x = n as Node;
    if (x.class === "SUBQUERY") throw new Refuse("a total has a subquery inside it");
    if (x.class === "COLUMN_REF") out.push(x);
    else if (x.class === "CASE") {
      for (const c of list(x.case_checks)) { walk(c.when_expr, (w) => { if (w.class === "COLUMN_REF") tests.push(w); }); valueRefs(c.then_expr, out, tests); }
      valueRefs(x.else_expr, out, tests);
    } else Object.values(x).forEach((v) => { if (v && typeof v === "object") valueRefs(v, out, tests); });
  }
  return { refs: out, tests };
}

// ---------- a row counted more than once ----------

const SUMS = /(^|_)(amount|amt|total|subtotal|revenue|sales|paid|payment|payments|balance|budget|spend|spent|value|qty|quantity|gross|net|refund|refunded|donation|income|profit|charge|charged|billed|due|owed|invoiced|deposit|units|hours_worked|cost_total)(_|$)/;
const RATES = /(^|_)(unit|per|rate|pct|percent|percentage|monthly|yearly|annual|daily|hourly|list|share|weight|split|ratio|fraction|factor|avg|average|max|min|score|rating|age)(_|$)/;
const QUANTITY = /(^|_)(qty|quantity|units)(_|$)/; // a quantity times a unit price is an amount
const LOOKUPS = /plan|subscription|contract|lease|membership|retainer|employee|staff|product|price|tier|rate|catalog|menu|categor|currenc|tax|item_type|service|sku|calendar|region|countr/;

type Row = Record<string, string | null>;
type Trial = { after: Answer; row: Cell[]; cols: string[]; note: string };

class Fanout {
  asks: Ask[] = [];
  reads = new Set<string>();
  constructor(private run: Run, private facts: Facts, private query: string, private before: Answer, private choices: Choices, private keys: number[]) {}

  /** The query's own FROM and WHERE with the totals taken off: the rows a total really adds up. */
  private async listing(scope: Scope, items: Record<string, Node>): Promise<string> {
    const node = copy(scope.node);
    Object.assign(node, {
      modifiers: [], having: null, qualify: null, group_expressions: [], group_sets: [], aggregate_handling: "STANDARD_HANDLING",
      cte_map: { map: [...scope.ctes.values()].map((c) => c.entry) },
      select_list: Object.entries(items).map(([alias, e]) => ({ ...copy(e), alias })),
    });
    const out = await this.run(`SELECT json_deserialize_sql(${lit(JSON.stringify({ error: false, statements: [{ node, named_param_map: [] }] }))}) AS q`);
    return out.rows[0][0]!;
  }
  private async rows(sql: string): Promise<Row[]> {
    const a = await this.run(sql);
    return a.rows.map((r) => Object.fromEntries(r.map((v, i) => [a.columns[i], v])));
  }

  /** The same query with one more row in a table: a copy of a row it already reads, with a fresh id. */
  private async plus(table: string, rowid: string): Promise<Trial> {
    const t = this.facts.table(table)!, key = await this.facts.key(table);
    const type = t.columns.find((c) => c.name === key)?.type ?? "";
    const k = key ? ident(key) : "";
    const fresh = !key ? "*" : `* REPLACE (${type === "BIGINT" ? `(SELECT max(${k}) + 1 FROM ${ident(table)})` : type === "VARCHAR" ? `${k} || '-new'` : k} AS ${k})`;
    const row = (await this.run(`SELECT COLUMNS(*)::VARCHAR FROM (SELECT ${fresh} FROM ${ident(table)} WHERE rowid = ${Number(rowid)})`)).rows[0];
    const after = await this.trial(`INSERT INTO ${ident(table)} SELECT ${fresh} FROM ${ident(table)} WHERE rowid = ${Number(rowid)}`);
    return { after, row, cols: t.columns.map((c) => c.name), note: key ? `a copy of a row already there, with a new ${key}` : "a copy of a row already there" };
  }
  async trial(change: string): Promise<Answer> {
    await this.run("BEGIN");
    try { await this.run(change); return await answer(this.run, this.query); } finally { await this.run("ROLLBACK"); }
  }

  /** The total in this column that changed, matched by its group. A longer list is not a change: every line of the group must show a new total. */
  private moved(after: Answer, col: number) {
    const name = (r: (string | null)[]) => JSON.stringify(this.keys.map((k) => r[k]));
    const lines = (a: Answer) => {
      const out = new Map<string, (string | null)[][]>();
      for (const r of a.rows) out.set(name(r), [...(out.get(name(r)) ?? []), r]);
      return out;
    };
    const now = lines(after);
    for (const [key, rows] of lines(this.before)) {
      const row = rows[0], then = now.get(key) ?? [], next = then[0];
      if (rows.some((r) => !close(r[col], row[col])) || then.some((r) => !close(r[col], next[col]))) continue;
      if (next && !close(row[col], next[col])) return { from: row[col], to: next[col], group: this.before.rows.length > 1 || this.keys.length ? this.keys.map((k) => row[k] ?? "NULL").join(", ") : "" };
    }
    return null;
  }

  private label(s: Source) { return s.table ?? baseOf(s)?.table ?? s.alias; }

  /** The table a COUNT says it counts, read from its name: paid_orders ends in orders. Two tables in one name settle nothing. */
  private named(scope: Scope, name: string): Source | null {
    const SMALL = new Set(["n", "num", "number", "no", "of", "count", "cnt", "counts", "total", "the", "all", "distinct", "unique", "qty"]);
    const words = flat(name).split("_").filter((w) => !SMALL.has(w));
    const said = words.join("_");
    const names = (s: Source) => [this.label(s), s.alias].filter((x) => x.length > 2).flatMap((x) => { const f = flat(x), last = f.split("_").pop()!; return [f, flat(singular(x)), last, singular(last)]; });
    const hits = scope.sources.filter((s) => !s.silent).flatMap((s) => { const w = names(s).filter((x) => said === x || said.endsWith(`_${x}`)).sort((a, b) => b.length - a.length)[0]; return w ? [{ s, w }] : []; }).sort((a, b) => b.w.length - a.w.length);
    if (!hits.length || (hits[1] && hits[1].w.length === hits[0].w.length)) return null;
    const rest = `_${said.slice(0, said.length - hits[0].w.length)}_`;
    return scope.sources.some((s) => s !== hits[0].s && names(s).some((x) => rest.includes(`_${x}_`))) ? null : hits[0].s;
  }

  /** The column that ties a source to the ones being counted, however many tables lie between them. */
  private tie(scope: Scope, mine: Source[], by: Source): string | null {
    const seen = new Set(mine);
    for (let grown = true; grown; ) {
      grown = false;
      for (const [a, b] of scope.links)
        for (const [near, far] of [[a, b], [b, a]])
          if (seen.has(near.source) && !seen.has(far.source)) { if (far.source === by) return far.column; seen.add(far.source); grown = true; }
    }
    return null;
  }

  async column(col: number, totals: Total[]): Promise<Finding> {
    let held: Finding | null = null;
    for (const t of totals) {
      const arg = t.fn === "count" && (t.node.function_name === "count_star" || !list(t.node.children).length) ? null : (list(t.node.children)[0] ?? null);
      const f = await this.level(col, t, t.scope, arg, (t.node.filter as Node | null) ?? null, t.over ?? groupsOf(t.scope));
      if (f.status !== "holds") return f;
      held ??= f;
      if (f.more) held = f;
    }
    return held!;
  }

  private async level(col: number, t: Total, scope: Scope, value: Node | null, filter: Node | null, groups: Node[]): Promise<Finding> {
    const check = "fan-out" as const;
    const name = (this.before.columns[col] || t.name).replace("count_star()", "COUNT(*)");
    const open = scope.sources.filter((s) => !s.silent);
    const { refs, tests } = valueRefs(value);
    const places = refs.map((r) => at(scope, r));
    if (places.some((p) => !p)) throw new Refuse(`I can't tell which table ${(refs[places.indexOf(null)].column_names as string[]).join(".")} comes from`);
    let mine = [...new Set(places.map((p) => p!.source))];
    let sure = true, told = "";
    const group = (s: Source[]) => groups.some((g) => { let hit = false; walk(g, (x) => { const p = x.class === "COLUMN_REF" ? at(scope, x) : null; if (p && s.includes(p.source)) hit = true; }); return hit; });

    // A COUNT, or a sum of ones: what it counts is read from its name, then from the column it names or tests.
    const counting = t.fn === "count" || !refs.length;
    let named = false;
    if (counting) {
      if (!mine.length) { const tested = new Set(tests.map((r) => at(scope, r)?.source)); if (tested.size === 1) mine = [...tested].filter((s): s is Source => !!s); }
      const picked = this.choices[`count:${col}`];
      const home = open.length === 1 ? open[0] : open.find((s) => this.label(s) === picked) ?? this.named(scope, name);
      if (home) mine = [home];
      else sure = false;
      named = !!home && !picked && group([home]);
    }

    if (open.length > 1) {
      for (const [a, b] of scope.links) if (!a.source.silent && !b.source.silent) this.reads.add(`Your query joins ${this.label(a.source)} to ${this.label(b.source)} on ${b.column.toLowerCase() === a.column.toLowerCase() ? a.column : `${a.column} = ${b.column}`}.`);
      const id = (s: Source): Node => (s.table ? colRef(s.alias, "rowid") : call("row", s.cols.map((c) => colRef(s.alias, c))));
      const items: Record<string, Node> = {};
      open.forEach((s, i) => { items[`s${i}`] = id(s); });
      groups.forEach((g, i) => { items[`g${i}`] = g; });
      if (value && refs.length + tests.length) items.v = value;
      if (filter) items.f = filter;
      const nouns = await Promise.all(open.map((s) => this.noun(s)));
      nouns.forEach((n, i) => { if (n.key) items[`k${i}`] = colRef(open[i].alias, n.key); });
      const joined = (s: Source, to: Source[]) => { const c = this.tie(scope, to, s); if (c) items[`j${open.indexOf(s)}`] = colRef(s.alias, c); return c; };
      const ties = new Map(sure ? open.filter((s) => !mine.includes(s)).map((s) => [s, joined(s, mine)] as const) : []);
      const real = [filter ? "f" : "", items.v ? (t.fn === "sum" ? "v IS NOT NULL AND v <> 0" : "v IS NOT NULL") : ""].filter(Boolean).join(" AND ") || "true";
      const L = `(SELECT * FROM (${await this.listing(scope, items)}) WHERE ${real})`;
      const gs = groups.map((_, i) => `g${i}`);

      if ((await this.rows(`SELECT count(*)::VARCHAR AS n FROM ${L}`))[0].n === "0")
        return { check, status: "refused", sentence: `the join and filters leave no rows for ${name}, so there is nothing to count` };

      // Counting students per student gives 1 every time, so nobody means that: there the name is not enough.
      if (named && open.length > 1 && (await this.rows(`SELECT max(c)::VARCHAR AS c FROM (SELECT count(DISTINCT s${open.indexOf(mine[0])}) AS c FROM ${L} GROUP BY ${gs.join(", ")})`))[0].c === "1") sure = false;

      // Which sources does the join repeat, and by how much? Asked for every source when it is not known what a COUNT counts.
      const repeat = async (whose: Source[], by: Source) => {
        const a = whose.map((s) => `s${open.indexOf(s)}`), b = `s${open.indexOf(by)}`, i = open.indexOf(whose[0]), j = open.indexOf(by);
        const per = `SELECT ${[...a, ...gs].join(", ")}, count(DISTINCT ${b}) AS n, count(*) AS reps, min(${b})::VARCHAR AS b0${items.v ? ", any_value(v)::VARCHAR AS v" : ""}${items[`k${i}`] ? `, any_value(k${i})::VARCHAR AS k` : ""}${items[`j${j}`] ? `, any_value(j${j})::VARCHAR AS j` : ""} FROM ${L} WHERE ${a.map((x) => `${x} IS NOT NULL`).join(" AND ")} GROUP BY ALL`;
        return { a, i, j, per, top: (await this.rows(`SELECT n::VARCHAR AS n, reps::VARCHAR AS reps, * EXCLUDE (n, reps) FROM (${per}) WHERE n > 1 ORDER BY n DESC, ${[...a, ...gs].join(", ")} LIMIT 8`)) };
      };

      if (!sure && counting) {
        // Only worth a question if some reading of the COUNT would be wrong.
        const wrong: Source[] = [];
        for (const s of mine.length ? mine : open) for (const o of open) if (s !== o && !wrong.includes(s) && (await repeat([s], o)).top.length) wrong.push(s);
        if (!wrong.length) return { check, status: "holds", sentence: `The join does not repeat a row that ${name} counts.` };
        const labels = [...new Set(open.map((s) => this.label(s)))];
        this.asks.push({ id: `count:${col}`, lead: `${name} counts`, value: "", options: [{ value: "", label: "pick one" }, ...labels.map((l) => ({ value: l, label: l.replace(/_/g, " ") }))] });
        return { check, status: "refused", sentence: `${name} counts the joined rows, and I can't tell whether you meant ${labels.join(" or ").replace(/_/g, " ")}. Pick one below` };
      }

      const near = (s: Source) => (scope.links.some((l) => l.some((x) => x.source === s) && l.some((x) => mine.includes(x.source))) ? 0 : 1);
      for (const by of [...open].sort((a, b) => near(a) - near(b))) {
        if (mine.includes(by)) continue;
        let r = await repeat(mine, by);
        const theirs = baseOf(by), what = this.label(by), whose = nouns[r.i];
        let fresh = false;
        if (!r.top.length) {
          // Nothing repeats today. If the joined column is not this table's own key, a second row could turn up later: only the visitor knows.
          const link = ties.get(by), base = theirs && link ? theirs.column(link) : null;
          if (!theirs || !base || (await this.facts.key(theirs.table)) === base) continue;
          const askId = `many:${what}`;
          const can = this.choices[askId] === "many";
          if (!this.asks.some((q) => q.id === askId)) this.asks.push({ id: askId, lead: `In your files each ${whose.noun} here has one row in ${what}. A second one`, value: can ? "many" : "one", options: [{ value: "one", label: "can't happen" }, { value: "many", label: "can happen" }] });
          if (!can) continue;
          fresh = true;
          r = { ...r, top: await this.rows(`SELECT n::VARCHAR AS n, reps::VARCHAR AS reps, * EXCLUDE (n, reps) FROM (${r.per}) WHERE n = 1 ORDER BY ${[...r.a, ...gs].join(", ")} LIMIT 8`) };
        }

        // Should each row count once? A total the visitor named, on the table the query starts from: yes. A price looked up once per sale: ask.
        const columns = places.map((p) => flat(baseOf(p!.source)?.column(p!.column) ?? p!.column));
        const lookup = mine.every((s) => { const l = scope.links.flat().filter((x) => x.source === s); return open.indexOf(s) > open.indexOf(by) && l.length > 0; });
        let isLookup = lookup;
        if (lookup) for (const s of mine) { const b = baseOf(s), l = this.tie(scope, open.filter((x) => x !== s), s); const c = b && l ? b.column(l) : null; if (b && c && !(await this.facts.unique(b.table, c))) isLookup = false; }
        let divided = false; // an amount split by a count is meant to be added once per row
        walk(value, (x) => { if (/^\/\/?$/.test(fnOf(x))) walk(list(x.children)[1], (y) => { if (y.class === "COLUMN_REF") divided = true; }); });
        const summed = counting || (columns.some((c) => SUMS.test(c)) && (columns.some((c) => QUANTITY.test(c)) || !columns.some((c) => RATES.test(c))));
        if ((isLookup && !(counting && this.choices[`count:${col}`])) || !summed || divided || (!counting && mine.length === 1 && LOOKUPS.test(flat(this.label(mine[0]))))) sure = false;
        const askId = `once:${col}`, home = this.label(mine[0]);
        const reading = this.choices[askId] ?? (sure ? "once" : "");
        if (!this.asks.some((q) => q.id === askId))
          this.asks.push({ id: askId, lead: `${name} should count`, value: reading, options: [...(sure ? [] : [{ value: "", label: "pick one" }]), { value: "once", label: `each ${one(home)} once` }, { value: "each", label: `once per ${one(what)}` }] });
        if (!reading) return { check, status: "refused", sentence: `one ${one(home)} can match several ${what.replace(/_/g, " ")}, and ${name} may be meant to count it each time. Pick one below` };
        if (reading === "each") { told = `You said ${name} counts once per ${one(what)}. It does.`; continue; }
        if (tablesIn(by).some((x) => mine.some((m) => tablesIn(m).includes(x)))) throw new Refuse(`${what} is joined to itself`);
        if (!theirs) throw new Refuse(`the join repeats rows of ${home}, but ${what} is worked out inside the query, so I can't add one row to it`);

        for (const row of r.top) {
          const base = by.table ? null : theirs.column(ties.get(by) ?? "");
          const from = by.table ? [row.b0!] : !base ? [] : (await this.rows(`SELECT rowid::VARCHAR AS r FROM ${ident(theirs.table)} WHERE ${ident(base)}::VARCHAR = ${lit(row.j ?? "")} ORDER BY rowid LIMIT 12`)).map((x) => x.r!);
          for (const rowid of from) {
            const p = await this.plus(theirs.table, rowid);
            const hit = this.moved(p.after, col);
            if (!hit) continue;
            const here = gs.map((g) => `${g}::VARCHAR IS NOT DISTINCT FROM ${row[g] === null ? "NULL" : lit(row[g]!)}`);
            const inGroup = here.length ? ` WHERE ${here.join(" AND ")}` : "";
            const add = t.fn === "count" || !items.v ? "count(*)" : `${t.fn}(v)`;
            const [now] = await this.rows(`SELECT ${add}::VARCHAR AS x FROM ${L}${inGroup}`);
            const [each] = await this.rows(`SELECT ${add}::VARCHAR AS x FROM (SELECT DISTINCT ${[...r.a, ...gs, ...(items.v ? ["v"] : [])].join(", ")} FROM ${L}${inGroup})`);
            const [size] = await this.rows(`SELECT count(*) FILTER (n > 1)::VARCHAR AS hit, count(*)::VARCHAR AS total FROM (SELECT max(n) AS n FROM (${r.per}) GROUP BY ${r.a.join(", ")})`);
            const n = Number(row.n), reps = Number(row.reps), who = `${cap(whose.noun)}${row.k ? ` ${row.k}` : ""}`;
            const worth = row.v && !counting ? `its ${figure(row.v)}` : "it";
            const direct = scope.links.some((l) => l.some((x) => x.source === by) && l.some((x) => mine.includes(x.source)));
            const own = this.facts.table(theirs.table)!.name;
            return {
              check, status: "broken",
              sentence: fresh
                ? `One more row in ${own} for ${whose.noun}${row.k ? ` ${row.k}` : ""} and ${worth} is counted twice.`
                : `${who} ${direct ? "has" : "is joined to"} ${many(n, what)}, so ${worth} was ${t.fn === "avg" ? `averaged in ${times(reps)}` : `counted ${times(reps)}`}.`,
              more: fresh ? "Nothing is counted twice in these files yet. This is what the first extra row does." : `${Number(size.hit).toLocaleString("en-US")} of ${many(Number(size.total), home)} ${size.hit === "1" ? "is" : "are"} counted more than once.`,
              names: ["as written", "one more row"],
              label: `${name}${hit.group ? ` (${hit.group})` : ""}`,
              before: figure(hit.from), after: figure(hit.to),
              once: !fresh && now && close(now.x, hit.from) && !close(each.x, now.x) ? figure(each.x) : undefined,
              added: { table: own, columns: p.cols, row: p.row, note: p.note },
            };
          }
        }
        throw new Refuse(`the join repeats rows of ${home}, but one more row did not move ${name}, so I can't be sure they are counted twice`);
      }
    }

    // The total reads a WITH or subquery that only passes rows through: the join may be in there.
    if (mine.length === 1 && mine[0].sub && plain(mine[0].sub)) {
      const src = mine[0], sub = src.sub!, outs = outputs(sub);
      const inner = (n: Node): Node => {
        const a = at(scope, n);
        return a?.source === src ? { ...copy(outs[src.cols.indexOf(a.column)].expr), alias: "" } : n;
      };
      const swap = (n: unknown): unknown => (Array.isArray(n) ? n.map(swap) : n && typeof n === "object" ? ((n as Node).class === "COLUMN_REF" ? inner(n as Node) : Object.fromEntries(Object.entries(n).map(([k, v]) => [k, swap(v)]))) : n);
      // Everything the outer query tests or groups by keeps two rows apart, so only rows it treats the same are compared.
      const apart: Node[] = [];
      const note = (x: unknown) => walk(x, (n) => { const a = n.class === "COLUMN_REF" ? at(scope, n) : null; if (a?.source === src) apart.push(inner(n)); });
      [groups, scope.node.where_clause, scope.node.from_table, filter, tests].forEach(note);
      return this.level(col, t, sub, value ? (swap(value) as Node) : null, null, apart);
    }
    return { check, status: "holds", sentence: told || (open.length === 1 && open[0].table && scope === t.scope ? `${name} reads one table, so no join can repeat a row.` : `Each row behind ${name} is counted once in your files.`) };
  }

  /** What to call one row of a source: order 7. */
  private async noun(s: Source): Promise<{ noun: string; key: string | null }> {
    const b = baseOf(s);
    if (!b) return { noun: `${s.alias} row`, key: null };
    const key = await this.facts.key(b.table);
    return { noun: one(b.table), key: key ? s.cols.find((c) => b.column(c) === key) ?? null : null };
  }
}

async function fanOut(run: Run, facts: Facts, query: string, ast: Node, before: Answer, choices: Choices): Promise<{ findings: Finding[]; asks: Ask[]; reads: string[] }> {
  const check = "fan-out" as const;
  const only = (status: Finding["status"], sentence: string) => ({ findings: [{ check, status, sentence }], asks: [], reads: [] });
  let f: Fanout | null = null;
  try {
    const scope = build(((ast.statements as Node[])[0].node ?? {}) as Node, new Map(), facts);
    const outs = outputs(scope);
    if (outs.length !== before.columns.length) throw new Refuse("I can't line its columns up with the answer");
    const items = outs.map((o) => behind(o, facts));
    const found = items.flatMap((x, i) => (x.totals.length ? [i] : []));
    const wide = (s: Scope): boolean => s.sources.filter((x) => !x.silent).length > 1 || s.sources.some((x) => x.sub && wide(x.sub));
    if (!found.length) {
      if (items.some((x) => x.window) && wide(scope)) throw new Refuse("it counts with OVER (...), which this check does not read");
      const lossy = items.flatMap((x) => x.distinct).find((t) => t.fn !== "count" && wide(t.scope));
      if (lossy) throw new Refuse(`${lossy.fn.toUpperCase()}(DISTINCT ...) hides repeated rows but also drops equal amounts, so no single row can prove it`);
      if (items.some((x) => x.distinct.length)) return only("holds", "COUNT(DISTINCT ...) counts each value once, however often the join repeats it.");
      let having = false;
      walk(scope.node.having, (n) => { if (TOTALS.includes(fnOf(n))) having = true; });
      if (having && wide(scope)) throw new Refuse("its total is only used to filter, in HAVING, and never shown");
      return only("not-applicable", "The answer has no SUM, COUNT or AVG in it.");
    }
    const keys = items.flatMap((x, i) => (!x.totals.length && !x.distinct.length && !x.window && !x.other ? [i] : []));
    f = new Fanout(run, facts, query, before, choices, keys);
    const findings: Finding[] = [];
    for (const col of found) {
      try { findings.push(await f.column(col, items[col].totals)); } catch (e) {
        if (!(e instanceof Refuse)) throw e;
        findings.push({ check, status: "refused", sentence: e.message });
      }
    }
    if (items.some((x) => x.window) && wide(scope)) findings.push({ check, status: "refused", sentence: "one column counts with OVER (...), which this check does not read" });
    const rank = { broken: 0, refused: 1, holds: 2, "not-applicable": 3 };
    findings.sort((a, b) => rank[a.status] - rank[b.status]);
    // With a verdict on one column, an open question about another is only noise.
    return { findings: findings.filter((x, i) => x.status === findings[0].status && findings.findIndex((y) => y.sentence === x.sentence) === i), asks: findings[0].status === "broken" ? f.asks.filter((a) => a.value) : f.asks, reads: [...f.reads] };
  } catch (e) {
    const why = e instanceof Refuse ? e.message : "I could not follow how its rows are put together";
    return { ...only("refused", why), asks: f?.asks ?? [], reads: [...(f?.reads ?? [])] };
  }
}

// ---------- NOT IN and BETWEEN ----------

async function notIn(run: Run, facts: Facts, query: string, ast: Node, before: Answer, choices: Choices, trial: (sql: string) => Promise<Answer>): Promise<{ finding: Finding; asks: Ask[] }> {
  const check = "not-in-null" as const;
  const targets = notInTargets(ast, facts.tables);
  let used = false;
  walk(ast, (n, parent) => { if (n.class === "SUBQUERY" && n.subquery_type === "ANY" && parent?.type === "OPERATOR_NOT") used = true; });
  if (!targets.length) return { finding: used ? { check, status: "refused", sentence: "I can't tell which column its NOT IN reads" } : { check, status: "not-applicable", sentence: "There is no NOT IN with a subquery." }, asks: [] };
  const asks: Ask[] = [];
  const label = before.rows.length === 1 && before.columns.length === 1 ? before.columns[0] : "rows in the answer";
  const size = (a: Answer) => (a.rows.length === 1 && a.columns.length === 1 ? figure(a.rows[0][0]) : a.rows.length.toLocaleString("en-US"));
  const nothing = (a: Answer) => !a.rows.length || (a.rows.length === 1 && a.rows[0].every((v) => v === null || Number(v) === 0));
  let held = "";
  for (const { table, column } of targets) {
    const blanks = Number((await run(`SELECT count(*)::VARCHAR FROM ${ident(table)} WHERE ${ident(column)} IS NULL`)).rows[0][0]);
    if (blanks) {
      const without = await trial(`DELETE FROM ${ident(table)} WHERE ${ident(column)} IS NULL`);
      if (!nothing(before) || nothing(without) || alike(before, without)) { held = `${column} is empty in ${many(blanks, table)}, and the answer does not depend on it.`; continue; }
      const t = facts.table(table)!;
      const row = (await run(`SELECT COLUMNS(*)::VARCHAR FROM (SELECT * FROM ${ident(table)} WHERE ${ident(column)} IS NULL ORDER BY rowid LIMIT 1)`)).rows[0];
      return {
        asks, finding: {
          check, status: "broken", label, names: [blanks === 1 ? "without that row" : "without those rows", "as written"], before: size(without), after: size(before),
          sentence: `${column} is empty in ${blanks === 1 ? `1 row of ${table}` : `${blanks.toLocaleString("en-US")} rows of ${table}`}, so NOT IN matched nothing.`,
          more: "One NULL in the list and SQL can't say that anything is not in it.",
          added: { table, columns: t.columns.map((c) => c.name), row, note: `the ${blanks === 1 ? "row" : "first row"} with no ${column}` },
        },
      };
    }
    if ((await facts.key(table)) === column) { held = `${column} is never empty in ${table}.`; continue; }
    const id = `null:${table}.${column}`, can = choices[id] === "yes";
    asks.push({ id, lead: `${column} is never empty in ${table}. An empty one`, value: can ? "yes" : "no", options: [{ value: "no", label: "can't happen" }, { value: "yes", label: "can happen" }] });
    held = `${column} is never empty in ${table}, so NOT IN works on these files.`;
    if (!can) continue;
    const t = facts.table(table)!;
    const pick = `SELECT * REPLACE (NULL AS ${ident(column)}) FROM ${ident(table)} ORDER BY rowid LIMIT 1`;
    const after = await trial(`INSERT INTO ${ident(table)} ${pick}`);
    if (alike(before, after) || !nothing(after)) continue;
    const row = (await run(`SELECT COLUMNS(*)::VARCHAR FROM (${pick})`)).rows[0];
    return { asks, finding: { check, status: "broken", label, names: ["as written", "one empty row"], before: size(before), after: size(after), sentence: `One row in ${table} with no ${column} and NOT IN matches nothing.`, more: "Your files have no such row yet. This is what the first one does.", added: { table, columns: t.columns.map((c) => c.name), row, note: `one row with ${column} left empty` } } };
  }
  return { finding: { check, status: "holds", sentence: held }, asks };
}

async function between(run: Run, facts: Facts, ast: Node, before: Answer, trial: (sql: string) => Promise<Answer>): Promise<Finding> {
  const check = "between-end" as const;
  const targets = betweenTargets(ast, facts.tables);
  if (!targets.length) return { check, status: "not-applicable", sentence: "There is no BETWEEN that ends on a plain date." };
  let held = "";
  for (const { table, column, end } of targets) {
    const t = facts.table(table)!, type = t.columns.find((c) => c.name === column)?.type ?? "", c = ident(column), T = ident(table);
    if (type === "DATE") { held = `${column} holds dates with no time, so the end date is counted whole.`; continue; }
    if (type !== "TIMESTAMP") return { check, status: "refused", sentence: `${column} was read as text, not as a date` };
    if ((await run(`SELECT count(*)::VARCHAR FROM ${T} WHERE ${c} <> date_trunc('day', ${c})`)).rows[0][0] === "0") { held = `Every ${column} is at midnight, so the end date is counted whole.`; continue; }
    // Move rows to midnight on the end date, then one second later. If the two answers differ, halve the rows until one is left.
    const n = Number((await run(`SELECT count(*)::VARCHAR FROM ${T}`)).rows[0][0]);
    const put = (lo: number, hi: number, time: string) => trial(`UPDATE ${T} SET ${c} = TIMESTAMP '${end} ${time}' WHERE rowid >= ${lo} AND rowid < ${hi}`);
    const differs = async (lo: number, hi: number) => !alike(await put(lo, hi, "00:00:00"), await put(lo, hi, "00:00:01"));
    let lo = 0, hi = n;
    if (!(await differs(lo, hi))) { held = "The end date is counted whole, or not at all."; continue; }
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (await differs(lo, mid)) hi = mid; else lo = mid; }
    if (!(await differs(lo, hi))) return { check, status: "refused", sentence: `no single row of ${table} shows what happens at midnight on ${end}` };
    const midnight = await put(lo, hi, "00:00:00"), later = await put(lo, hi, "00:00:01");
    const late = Number((await run(`SELECT count(*)::VARCHAR FROM ${T} WHERE ${c} > TIMESTAMP '${end} 00:00:00' AND ${c} < TIMESTAMP '${end} 00:00:00' + INTERVAL 1 DAY`)).rows[0][0]);
    const row = (await run(`SELECT COLUMNS(*)::VARCHAR FROM (SELECT * REPLACE (TIMESTAMP '${end} 00:00:00' AS ${c}) FROM ${T} WHERE rowid = ${lo})`)).rows[0];
    const lone = before.columns.length === 1 && midnight.rows.length === 1 && later.rows.length === 1;
    return {
      check, status: "broken", label: lone ? before.columns[0] : "rows in the answer", names: ["one second later", "at midnight"],
      before: lone ? figure(later.rows[0][0]) : later.rows.length.toLocaleString("en-US"), after: lone ? figure(midnight.rows[0][0]) : midnight.rows.length.toLocaleString("en-US"),
      sentence: `A row at ${end} 00:00:00 is counted, and the same row one second later is not.`,
      more: late && !end.endsWith("-01") ? `Your files have ${late.toLocaleString("en-US")} ${late === 1 ? "row" : "rows"} later that day, left out.` : "BETWEEN stops at the first second of its end date.",
      added: { table, columns: t.columns.map((x) => x.name), row, note: `a row of yours moved to midnight on ${end}` },
    };
  }
  return { check, status: "holds", sentence: held };
}

// ---------- the whole thing ----------

export async function checkOwn(run: Run, query: string, tables: CsvTable[], choices: Choices = {}): Promise<Report> {
  return inOwn(run, async () => {
    const facts = new Facts(run, tables.map((t) => ({ name: t.name, columns: t.columns, rows: [] })));
    // The parser marks where each word stood. Those marks are too large for a JavaScript number, and nothing needs them.
    const ast = copy(await parse(run, query));
    walk(ast, (n) => { delete n.query_location; });
    const refuse = (sentence: string): Report => ({ answer: { columns: [], rows: [] }, findings: [{ check: "fan-out", status: "refused", sentence }], reads: [], asks: [] });
    if ((ast.statements as Node[]).length > 1) return refuse("it holds more than one query");
    const size = Number((await run(`SELECT count(*)::VARCHAR FROM (${clean(query)}\n) AS q`)).rows[0][0]);
    if (size > MAX_ANSWER) return refuse(`its answer has ${size.toLocaleString("en-US")} rows, and I compare up to ${MAX_ANSWER.toLocaleString("en-US")}`);
    const before = await answer(run, query);
    if (!alike(before, await answer(run, query))) return refuse("it gives a different answer each time it runs");
    const trial = async (sql: string) => {
      await run("BEGIN");
      try { await run(sql); return await answer(run, query); } finally { await run("ROLLBACK"); }
    };
    const fan = await fanOut(run, facts, query, ast, before, choices);
    const blank = await notIn(run, facts, query, ast, before, choices, trial);
    const end = await between(run, facts, ast, before, trial);
    return { answer: before, findings: [...fan.findings, blank.finding, end], reads: fan.reads, asks: [...fan.asks, ...blank.asks] };
  });
}

/** The one line that sums a report up. A refusal is never dressed as a pass. */
export function headline(r: Report): { state: "broken" | "refused" | "holds" | "nothing"; text: string; finding?: Finding } {
  const broken = r.findings.find((f) => f.status === "broken");
  if (broken) return { state: "broken", text: broken.sentence, finding: broken };
  const refused = r.findings.find((f) => f.status === "refused");
  if (refused) return { state: "refused", text: `I can't check this one, because ${refused.sentence}.`, finding: refused };
  const holds = r.findings.find((f) => f.status === "holds");
  if (holds) return { state: "holds", text: "Nothing is miscounted in these files.", finding: holds };
  return { state: "nothing", text: "None of the three checks applies to this query." };
}

export type Join = { from: Ref; to: Ref; several: boolean };

/** Which column joins which table, judged by name and then by the values: at least half must be found on the other side. */
export async function guessJoins(run: Run, tables: CsvTable[]): Promise<Join[]> {
  return inOwn(run, async () => {
    const facts = new Facts(run, tables.map((t) => ({ name: t.name, columns: t.columns, rows: [] })));
    const out: Join[] = [];
    for (const to of tables) {
      const key = await facts.key(to.name);
      if (!key) continue;
      const names = new Set([flat(key), `${flat(singular(to.name))}_${flat(key)}`, `${flat(singular(to.name))}_id`]);
      if (flat(key) === "id") names.delete("id");
      for (const from of tables) {
        if (from === to) continue;
        const col = from.columns.find((c) => names.has(flat(c.name)));
        if (!col) continue;
        const [hit, all] = (await run(`SELECT count(*) FILTER (${ident(col.name)}::VARCHAR IN (SELECT ${ident(key)}::VARCHAR FROM ${ident(to.name)}))::VARCHAR, count(${ident(col.name)})::VARCHAR FROM ${ident(from.name)}`)).rows[0];
        if (!Number(all) || Number(hit) / Number(all) < 0.5) continue;
        out.push({ from: { table: from.name, column: col.name }, to: { table: to.name, column: key }, several: !(await facts.unique(from.name, col.name)) });
      }
    }
    return out;
  });
}

/** DuckDB's error for someone who knows their own tables. */
export function explainOwn(message: string, tables: CsvTable[]): string {
  const first = message.split("\n")[0].replace(/^\w+ Error: /, "");
  if (/Only SELECT statements/i.test(first)) return "Only a SELECT can be checked. Paste the query that gives the number.";
  const table = /Table with name "?([^"\s]+)"? does not exist/i.exec(first)?.[1];
  if (table) return `There is no table called ${table} here. Yours ${tables.length === 1 ? "is" : "are"} ${tables.map((t) => t.name).join(", ")}.`;
  const column = /[Cc]olumn (?:named |with name )?"?([^"]+?)"? (?:not found|does not exist)/.exec(first)?.[1] ?? /does not have a column named "?([^"]+)"?/i.exec(first)?.[1];
  if (column) return `There is no column called ${column}. A name with a space in it needs double quotes.`;
  return `DuckDB could not run this query: ${first.slice(0, 220)}`;
}
