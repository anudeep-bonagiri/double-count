// The three checks. Each one adds a single row that should not move the answer,
// reruns the query, and reports whether the answer moved.
// Nothing here knows about the browser: it only needs a function that runs SQL.

export type Cell = string | number | null;
export type Column = { name: string; type: string };
export type Table = { name: string; columns: Column[]; rows: Cell[][] };
export type Answer = { columns: string[]; rows: (string | null)[][] };
/** Runs one SQL statement and returns every value as text (or null). */
export type Run = (sql: string) => Promise<Answer>;

export type CheckName = "fan-out" | "not-in-null" | "between-end";
export type CheckResult = {
  check: CheckName;
  status: "broken" | "holds" | "not-applicable";
  sentence: string;
  before?: Answer;
  after?: Answer;
  added?: { table: string; row: Cell[] };
  breakingTables?: Table[];
  cell?: Moved; // the one number that moved, when the answer has more than one
  held?: number[]; // the columns the added row should not move. Missing means all of them
  measure?: Ref; // the column the moved total adds up
};
/** One number inside an answer: its column, and the group it belongs to when there are several rows. */
export type Moved = { col: number; name: string; keyCol: number; key: string | null; from: string | null; to: string | null };

export type Node = Record<string, unknown>;
export type Ref = { table: string; column: string };

const lit = (v: Cell) =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`;
export const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
/** A query as people paste it: out of a code fence, with no closing semicolon or comment after it. */
export function clean(q: string): string {
  const fenced = /```(?:\w+)?[ \t]*\n([\s\S]*?)```/.exec(q);
  return (fenced ? fenced[1] : q).trim().replace(/(?:;\s*(?:--[^\n]*)?\s*)+$/, "");
}

export async function loadTables(run: Run, tables: Table[]): Promise<void> {
  for (const t of tables) {
    const cols = t.columns.map((c) => `${ident(c.name)} ${c.type}`).join(", ");
    await run(`CREATE OR REPLACE TABLE ${ident(t.name)} (${cols})`);
    if (t.rows.length) {
      const values = t.rows.map((r) => `(${r.map(lit).join(", ")})`).join(", ");
      await run(`INSERT INTO ${ident(t.name)} VALUES ${values}`);
    }
  }
}

export async function answer(run: Run, query: string): Promise<Answer> {
  return run(`SELECT COLUMNS(*)::VARCHAR FROM (${clean(query)}\n) AS double_count_q`);
}

export async function answerOn(run: Run, query: string, tables: Table[]): Promise<Answer> {
  await loadTables(run, tables);
  return answer(run, query);
}

const bag = (rows: (string | null)[][]) => JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());
/** Same rows in any order: a query with no ORDER BY may hand its groups back in a different one. */
export const same = (a: Answer, b: Answer) => bag(a.rows) === bag(b.rows);
const only = (a: Answer, cols: number[]): Answer => ({ columns: cols.map((c) => a.columns[c]), rows: a.rows.map((r) => cols.map((c) => r[c])) });

/** The first number that changed between two answers, matched by group and not by position. */
function movedCell(before: Answer, after: Answer, totals: number[], held: number[]): Moved | undefined {
  const keyCol = before.columns.findIndex((_, i) => !totals.includes(i));
  for (const [i, row] of before.rows.entries()) {
    const now = keyCol < 0 || before.rows.length === 1 ? after.rows[i] : after.rows.find((r) => r[keyCol] === row[keyCol]);
    const col = now ? held.find((c) => now[c] !== row[c]) : undefined;
    if (now && col !== undefined) return { col, name: before.columns[col], keyCol, key: before.rows.length > 1 && keyCol >= 0 ? row[keyCol] : null, from: row[col], to: now[col] };
  }
}

/** The number to print for an answer: the one that moved if that is known, else the whole answer. */
export function pick(a: Answer, cell?: Moved): string {
  if (!cell) return show(a);
  const row = cell.key === null ? a.rows[0] : a.rows.find((r) => r[cell.keyCol] === cell.key);
  return row?.[cell.col] ?? "NULL";
}

/** One short text for an answer: the value if it is a single cell, else a row count. */
export function show(a: Answer): string {
  if (a.rows.length === 1 && a.rows[0].length === 1) return a.rows[0][0] ?? "NULL";
  return `${a.rows.length} ${a.rows.length === 1 ? "row" : "rows"}`;
}

/** DuckDB's own parser output for the query. */
export async function parse(run: Run, query: string): Promise<Node> {
  const out = await run(`SELECT json_serialize_sql(${lit(clean(query))})::VARCHAR AS ast`);
  const ast = JSON.parse(out.rows[0][0] as string) as Node;
  if (ast.error) throw new Error(String(ast.error_message ?? "DuckDB could not parse the query"));
  return ast;
}

export function walk(node: unknown, visit: (n: Node, parent: Node | null) => void, parent: Node | null = null) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent);
  } else if (node && typeof node === "object") {
    const n = node as Node;
    visit(n, parent);
    for (const value of Object.values(n)) walk(value, visit, n);
  }
}

type Shape = {
  aliases: Map<string, string>; // alias or table name, lower case -> table name
  tables: string[];
};

function shapeOf(ast: unknown, layout: Table[]): Shape {
  const aliases = new Map<string, string>();
  const tables: string[] = [];
  walk(ast, (n) => {
    if (n.type === "BASE_TABLE" && typeof n.table_name === "string") {
      const known = layout.find((t) => t.name.toLowerCase() === (n.table_name as string).toLowerCase());
      if (!known) return;
      if (!tables.includes(known.name)) tables.push(known.name);
      aliases.set(known.name.toLowerCase(), known.name);
      if (typeof n.alias === "string" && n.alias) aliases.set(n.alias.toLowerCase(), known.name);
    }
  });
  return { aliases, tables };
}

/** Which table a column reference points at. Unqualified names fall back to the layout. */
function resolve(n: Node, shape: Shape, layout: Table[]): Ref | null {
  if (n.class !== "COLUMN_REF" || !Array.isArray(n.column_names)) return null;
  const names = n.column_names as string[];
  const column = names[names.length - 1];
  if (names.length >= 2) {
    const table = shape.aliases.get(names[names.length - 2].toLowerCase());
    return table ? { table, column: realColumn(layout, table, column) } : null;
  }
  const owners = shape.tables.filter((t) => hasColumn(layout, t, column));
  return owners.length === 1 ? { table: owners[0], column: realColumn(layout, owners[0], column) } : null;
}

const tableOf = (layout: Table[], name: string) => layout.find((t) => t.name === name)!;
const colIndex = (t: Table, column: string) =>
  t.columns.findIndex((c) => c.name.toLowerCase() === column.toLowerCase());
const hasColumn = (layout: Table[], table: string, column: string) =>
  colIndex(tableOf(layout, table), column) >= 0;
const realColumn = (layout: Table[], table: string, column: string) => {
  const t = tableOf(layout, table);
  const i = colIndex(t, column);
  return i >= 0 ? t.columns[i].name : column;
};

/** A copy of a row that looks like a new row: its id column, if it has one, gets the next number. */
function newRowFrom(t: Table, row: Cell[], keep: string[]): Cell[] {
  const copy = [...row];
  const i = t.columns.findIndex(
    (c) => c.name.toLowerCase() === "id" && !keep.includes(c.name) && /INT/i.test(c.type),
  );
  if (i >= 0) copy[i] = Math.max(0, ...t.rows.map((r) => Number(r[i]) || 0)) + 1;
  return copy;
}

const withRow = (tables: Table[], name: string, row: Cell[]): Table[] =>
  tables.map((t) => (t.name === name ? { ...t, rows: [...t.rows, row] } : t));

export const singular = (s: string) => s.replace(/ies$/i, "y").replace(/s$/i, "");
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const times = (n: number) => (n === 2 ? "twice" : `${n} times`);
const money = (column: string, v: Cell) =>
  /amount|price|total|revenue|cost|paid/i.test(column) ? `$${v}` : String(v);

/** What a SUM or AVG adds up. A CASE adds what it returns, not the columns it tests, unless it returns no column at all. */
function amountOf(fn: string, children: unknown): unknown {
  if (fn !== "sum" && fn !== "avg") return children;
  const returned: unknown[] = [];
  let cases = 0, columns = 0;
  const scan = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(scan);
    if (!x || typeof x !== "object") return;
    const n = x as Node;
    if (n.class === "CASE") {
      cases++;
      for (const c of n.case_checks as Node[]) scan(c.then_expr);
      return scan(n.else_expr);
    }
    if (n.class === "COLUMN_REF") { columns++; returned.push(n); return; }
    Object.values(n).forEach(scan);
  };
  scan(children);
  return cases && columns ? returned : children;
}
/** SUM(CASE ... THEN 1 ELSE 0 END): a count written as a sum. */
const countsRows = (n: Node) => {
  let arms = 0, columns = 0;
  walk(n.children, (c) => { if (c.class === "CASE") { arms++; walk([(c.case_checks as Node[]).map((k) => k.then_expr), c.else_expr], (x) => { if (x.class === "COLUMN_REF") columns++; }); } });
  return arms > 0 && !columns;
};
/** SUM(...) OVER (...) or AVG(...) OVER (...): a total printed on every row of a list. */
const windowTotal = (n: Node) => {
  const fn = n.class === "WINDOW" && typeof n.function_name === "string" ? n.function_name.toLowerCase() : "";
  let nested = false;
  walk(n.children, (c) => { if (c.class === "FUNCTION" && ["sum", "count", "avg", "count_star", "min", "max"].includes(String(c.function_name).toLowerCase())) nested = true; });
  return (fn === "sum" || fn === "avg") && !n.distinct && !nested ? fn : "";
};

/**
 * The window total that changed. A list gets one line longer when the join does, which is not an error, so lines are matched
 * by everything else on them. A total counts as moved only if every line with that name shows a new value.
 */
function movedOnList(before: Answer, after: Answer, totals: number[]): Moved | undefined {
  const keys = before.columns.map((_, i) => i).filter((i) => !totals.includes(i));
  const name = (r: (string | null)[]) => JSON.stringify(keys.map((k) => r[k]));
  for (const col of totals)
    for (const row of before.rows) {
      const was = new Set(before.rows.filter((r) => name(r) === name(row)).map((r) => r[col]));
      const now = after.rows.filter((r) => name(r) === name(row)).map((r) => r[col]);
      if (was.size === 1 && now.length && !now.includes(row[col]) && new Set(now).size === 1)
        return { col, name: before.columns[col], keyCol: keys[0] ?? -1, key: keys.length ? row[keys[0]] : null, from: row[col], to: now[0] };
    }
}

// Check 1: a second row on the many side of a join.
export async function checkFanOut(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "fan-out" as const;
  const ast = await parse(run, query);
  const shape = shapeOf(ast, tables);
  if (shape.tables.length < 2)
    return { check, status: "not-applicable", sentence: "The query reads one table, so no join can repeat a row." };

  type Measure = Ref & { fn: string; star?: boolean };
  const measures: Measure[] = [];
  // COUNT(*) AS shipments says what it counts. Any other COUNT(*) is read as a count of the first table in its FROM.
  const named = (item: unknown) => {
    const alias = String((item as Node | undefined)?.alias ?? "").toLowerCase();
    return alias ? shape.tables.find((t) => alias.includes(singular(t.toLowerCase()))) : undefined;
  };
  const links: [Ref, Ref][] = [];
  const top = ((ast.statements as Node[] | undefined)?.[0]?.node ?? {}) as Node;
  const items = top.type === "SELECT_NODE" && Array.isArray(top.select_list) ? (top.select_list as Node[]) : [];
  const listed: Node[] = []; // window totals in the answer itself
  walk(items, (n) => { if (windowTotal(n)) listed.push(n); });
  // SUM(CASE ... THEN 1 ELSE 0 END) AS big_shipments counts rows, and its name says which.
  const rowCounts = new Map<Node, string | undefined>();
  for (const item of items) walk(item, (n) => { if (n.class === "FUNCTION" && countsRows(n)) rowCounts.set(n, named(item)); });
  walk(ast, (n) => {
    const fn = typeof n.function_name === "string" ? n.function_name.toLowerCase() : "";
    if ((n.class === "FUNCTION" && ["sum", "count", "avg"].includes(fn) && !n.distinct) || (listed.includes(n))) {
      walk(amountOf(fn, n.children), (c) => {
        const ref = resolve(c, shape, tables);
        if (ref) measures.push(rowCounts.has(n) ? { table: rowCounts.get(n) ?? ref.table, column: "*", fn: "count" } : { ...ref, fn });
      });
    }
    if (n.type === "COMPARE_EQUAL" && n.left && n.right) {
      const a = resolve(n.left as Node, shape, tables);
      const b = resolve(n.right as Node, shape, tables);
      if (a && b && a.table !== b.table) links.push([a, b]);
    }
  });
  walk(ast, (n) => {
    if (n.type !== "SELECT_NODE") return;
    let first = n.from_table as Node | undefined;
    while (first?.type === "JOIN") first = first.left as Node | undefined;
    const table = first?.type === "BASE_TABLE" ? shape.aliases.get(String(first.table_name).toLowerCase()) : undefined;
    if (!table) return;
    let counts = table;
    const scan = (x: unknown) => {
      if (Array.isArray(x)) return x.forEach(scan);
      if (!x || typeof x !== "object") return;
      const f = x as Node;
      if (f.type === "SELECT_NODE") return; // a subquery counts its own FROM
      const fn = typeof f.function_name === "string" ? f.function_name.toLowerCase() : "";
      const args = Array.isArray(f.children) ? (f.children as Node[]) : [];
      const star = fn === "count_star" || (fn === "count" && !f.distinct && args.length > 0 && args.every((c) => c.class === "CONSTANT"));
      if (f.class === "FUNCTION" && star) measures.push({ table: counts, column: "*", fn: "count", star: counts === table });
      else Object.values(f).forEach(scan);
    };
    for (const item of (n.select_list as Node[] | undefined) ?? []) { counts = named(item) ?? table; scan(item); }
    counts = table;
    scan([n.having, n.qualify, n.modifiers]);
  });
  if (!measures.length)
    return { check, status: "not-applicable", sentence: "The query has no SUM, COUNT or AVG that can be tied to one table." };

  // Each column of the answer on its own: SUM(o.amount) should not move when a shipment is added, even if COUNT(s.id) next to it should.
  const from = (() => {
    let first = top.from_table as Node | undefined;
    while (first?.type === "JOIN") first = first.left as Node | undefined;
    return first?.type === "BASE_TABLE" ? shape.aliases.get(String(first.table_name).toLowerCase()) : undefined;
  })();
  const plain = items.every((i) => i.class !== "STAR");
  const perColumn: Set<string>[] = items.map((item) => {
    const out = new Set<string>();
    const scan = (x: unknown) => {
      if (Array.isArray(x)) return x.forEach(scan);
      if (!x || typeof x !== "object") return;
      const f = x as Node;
      if (f.type === "SELECT_NODE") return;
      const fn = typeof f.function_name === "string" ? f.function_name.toLowerCase() : "";
      if ((f.class === "FUNCTION" && ["sum", "count", "avg", "count_star"].includes(fn) && !f.distinct) || listed.includes(f)) {
        let tied = false;
        walk(amountOf(fn, f.children), (c) => { const ref = resolve(c, shape, tables); if (ref) { out.add(rowCounts.get(f) ?? ref.table); tied = true; } });
        const home = named(item) ?? from;
        if (!tied && home) out.add(home);
        return;
      }
      Object.values(f).forEach(scan);
    };
    scan(item);
    return out;
  });
  const totals = perColumn.flatMap((t, i) => (t.size ? [i] : []));

  const measured = new Set(measures.map((m) => m.table));
  const others = shape.tables.filter((t) => !measured.has(t));
  const heldFor = (name: string) => (others.includes(name) ? undefined : totals.filter((i) => !perColumn[i].has(name)));
  const mixed = plain ? shape.tables.filter((t) => measured.has(t) && heldFor(t)!.length > 0) : [];
  if (!others.length && !mixed.length)
    return { check, status: "not-applicable", sentence: "Every joined table feeds a total, so a new row is meant to move the answer." };

  // A table joined on its own id is the one side of the join. A second row with
  // the same id is not a change that can happen, so it is not tried.
  const joinColsOf = (name: string) => links.flat().filter((r) => r.table === name).map((r) => r.column);
  const open = [...others, ...mixed];
  const tried = open.filter((name) => !joinColsOf(name).some((c) => c.toLowerCase() === "id"));
  if (!tried.length)
    return { check, status: "not-applicable", sentence: `${cap(open.join(" and "))} ${open.length === 1 ? "is" : "are"} joined on ${open.length === 1 ? "its" : "their"} own id, so no second row can be added there.` };

  const before = await answerOn(run, query, tables);
  for (const name of tried) {
    const t = tableOf(tables, name);
    const joinCols = joinColsOf(name);
    for (const row of t.rows) {
      const added = newRowFrom(t, row, joinCols);
      const breakingTables = withRow(tables, name, added);
      const after = await answerOn(run, query, breakingTables);
      const held = heldFor(name);
      const onList = listed.length ? movedOnList(before, after, held ?? totals) : undefined;
      if (listed.length) {
        if (!onList) continue;
      } else if (held) {
        // New groups cannot be lined up with the old ones, so only the same groups are compared.
        const cols = before.columns.map((_, i) => i).filter((i) => held.includes(i) || !totals.includes(i));
        if (before.rows.length !== after.rows.length || same(only(before, cols), only(after, cols))) continue;
      } else if (same(before, after)) continue;
      const cell = onList ? onList : before.rows.length === 1 && before.columns.length === 1 ? undefined : movedCell(before, after, totals, held ?? before.columns.map((_, i) => i));
      const own = cell && perColumn[cell.col]?.size ? perColumn[cell.col] : measured;

      let sentence = `One more row in ${name} moved ${cell ? cell.name : "the answer"} from ${pick(before, cell)} to ${pick(after, cell)}, but that total does not come from ${name}.`;
      let measure: Measure | undefined;
      const link = links.find(([a, b]) => (a.table === name && own.has(b.table)) || (b.table === name && own.has(a.table)));
      if (link) {
        const [mine, theirs] = link[0].table === name ? link : [link[1], link[0]];
        const key = added[colIndex(t, mine.column)];
        const n = breakingTables.find((x) => x.name === name)!.rows.filter((r) => r[colIndex(t, mine.column)] === key).length;
        const m = tableOf(tables, theirs.table);
        measure = measures.find((x) => x.table === theirs.table)!;
        const hit = m.rows.find((r) => r[colIndex(m, theirs.column)] === key);
        if (hit && measure.fn !== "count") {
          sentence = `${cap(singular(m.name))} ${key} has ${n} ${n === 1 ? singular(name) : name}, so its ${money(measure.column, hit[colIndex(m, measure.column)])} was counted ${times(n)}.`;
        } else if (hit) {
          sentence = `${cap(singular(m.name))} ${key} has ${n} ${n === 1 ? singular(name) : name}, so it was counted ${times(n)}.${measure.star ? ` That is right for ${name}, wrong for ${m.name}.` : ""}`;
        }
      }
      return { check, status: "broken", sentence, before, after, added: { table: name, row: added }, breakingTables, cell, held, measure };
    }
  }
  return { check, status: "holds", before, sentence: `A second row was added to ${tried.join(" and ")} for each key in turn. The answer stayed at ${show(before)}.` };
}

/** The columns a NOT IN subquery reads: one NULL in any of them and NOT IN matches nothing. */
export function notInTargets(ast: Node, tables: Table[]): Ref[] {
  const targets: Ref[] = [];
  walk(ast, (n, parent) => {
    if (n.class !== "SUBQUERY" || n.subquery_type !== "ANY" || parent?.type !== "OPERATOR_NOT") return;
    const inner = (n.subquery as Node)?.node as Node | undefined;
    if (!inner) return;
    const shape = shapeOf(inner.from_table, tables);
    const first = (inner.select_list as Node[] | undefined)?.[0];
    const ref = first ? resolve(first, shape, tables) : null;
    if (ref) targets.push(ref);
  });
  return targets;
}

// Check 2: one NULL inside a NOT IN list.
export async function checkNotInNull(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "not-in-null" as const;
  const targets = notInTargets(await parse(run, query), tables);
  if (!targets.length)
    return { check, status: "not-applicable", sentence: "The query has no NOT IN over a subquery." };

  const before = await answerOn(run, query, tables);
  for (const ref of targets) {
    const t = tableOf(tables, ref.table);
    const i = colIndex(t, ref.column);
    for (const row of t.rows) {
      const added = newRowFrom(t, row, [ref.column]);
      added[i] = null;
      const breakingTables = withRow(tables, ref.table, added);
      const after = await answerOn(run, query, breakingTables);
      if (same(before, after)) continue;
      return {
        check, status: "broken", before, after, added: { table: ref.table, row: added }, breakingTables,
        sentence: `One ${singular(ref.table)} has no ${ref.column}, so NOT IN matched nothing and the answer went from ${show(before)} to ${show(after)}.`,
      };
    }
  }
  return { check, status: "holds", before, sentence: `A row with no ${targets[0].column} was added to ${targets[0].table}. The answer stayed at ${show(before)}.` };
}

/** Date columns compared with BETWEEN whose end is a plain date. */
export function betweenTargets(ast: Node, tables: Table[]): (Ref & { end: string })[] {
  const shape = shapeOf(ast, tables);
  const targets: (Ref & { end: string })[] = [];
  const constant = (n: Node | undefined): string | null => {
    if (!n) return null;
    if (n.class === "CAST") return constant(n.child as Node);
    const v = (n.value as Node | undefined)?.value;
    return n.class === "CONSTANT" && typeof v === "string" ? v : null;
  };
  walk(ast, (n) => {
    if (n.class !== "BETWEEN") return;
    let input = n.input as Node;
    if (input?.class === "CAST") input = input.child as Node;
    const ref = input ? resolve(input, shape, tables) : null;
    const end = constant(n.upper as Node);
    if (ref && end && /^\d{4}-\d{2}-\d{2}$/.test(end)) targets.push({ ...ref, end });
  });
  return targets;
}

// Check 3: a row at midnight on the end date of a BETWEEN.
export async function checkBetweenEnd(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "between-end" as const;
  const targets = betweenTargets(await parse(run, query), tables);
  if (!targets.length)
    return { check, status: "not-applicable", sentence: "The query has no BETWEEN that ends on a plain date." };

  const before = await answerOn(run, query, tables);
  for (const ref of targets) {
    const t = tableOf(tables, ref.table);
    const i = colIndex(t, ref.column);
    if (!/TIMESTAMP|DATETIME/i.test(t.columns[i].type)) continue;
    for (const row of t.rows) {
      const added = newRowFrom(t, row, []);
      added[i] = `${ref.end} 00:00:00`;
      const breakingTables = withRow(tables, ref.table, added);
      const after = await answerOn(run, query, breakingTables);
      if (same(before, after)) continue;
      const later = [...added];
      later[i] = `${ref.end} 00:00:01`;
      const afterLater = await answerOn(run, query, withRow(tables, ref.table, later));
      if (!same(before, afterLater)) continue; // the whole end day is counted, which is consistent
      return {
        check, status: "broken", before, after, added: { table: ref.table, row: added }, breakingTables,
        sentence: `A row at ${ref.end} 00:00:00 was counted, and the same row one second later was not. The answer went from ${show(before)} to ${show(after)}.`,
      };
    }
  }
  return { check, status: "holds", before, sentence: `A row at midnight on the end date was added. The answer stayed at ${show(before)}, or the whole end day is counted.` };
}

export async function runChecks(run: Run, query: string, tables: Table[]): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const fn of [checkFanOut, checkNotInNull, checkBetweenEnd]) results.push(await fn(run, query, tables));
  return results;
}

export type FixResult = {
  holds: boolean;
  reason: string;
  onStart?: Answer; // the rewrite on the starting table
  onBreaking?: Answer; // the rewrite on the breaking table
};

/** The tables with every value of one column made equal, so a fix cannot pass only because two rows happen to differ. */
const levelled = (tables: Table[], ref: Ref): Table[] =>
  tables.map((t) => {
    const i = t.name === ref.table ? colIndex(t, ref.column) : -1;
    return i < 0 || !t.rows.length ? t : { ...t, rows: t.rows.map((r) => r.map((v, j) => (j === i ? t.rows[0][i] : v))) };
  });

/**
 * A rewrite is shown only if it gives the old answer on the starting table and does not move on the breaking table.
 * Both are run twice: as they are, and again with every amount the same, which is what catches SUM(DISTINCT amount).
 */
export async function verifyFix(run: Run, original: string, rewrite: string, start: Table[], breaking: Table[], broken?: Pick<CheckResult, "cell" | "held" | "measure">): Promise<FixResult> {
  try {
    const { cell, held, measure } = broken ?? {};
    const steady = (onStart: Answer, onBreaking: Answer, moved: Answer) => {
      if (!held) return same(onStart, onBreaking);
      const keep = onStart.columns.map((_, i) => i).filter((i) => held.includes(i));
      const rest = onStart.columns.map((_, i) => i).filter((i) => !held.includes(i));
      return same(only(onStart, keep), only(onBreaking, keep)) && same(only(moved, rest), only(onBreaking, rest));
    };
    const want = await answerOn(run, original, start);
    const onStart = await answerOn(run, rewrite, start);
    const moved = held ? await answerOn(run, original, breaking) : want;
    const onBreaking = await answerOn(run, rewrite, breaking);
    if (!same(want, onStart))
      return { holds: false, onStart, onBreaking, reason: `The rewrite gives ${pick(onStart, cell)} on the starting table. The query gave ${pick(want, cell)}.` };
    if (!steady(onStart, onBreaking, moved))
      return { holds: false, onStart, onBreaking, reason: `The rewrite still moves: ${pick(onStart, cell)} became ${pick(onBreaking, cell)} on the breaking table.` };
    if (measure && measure.column !== "*" && measure.column.toLowerCase() !== "id") {
      const evenStart = levelled(start, measure), evenBreaking = levelled(breaking, measure);
      const evenWant = await answerOn(run, original, evenStart);
      const even = await answerOn(run, rewrite, evenStart);
      if (!same(evenWant, even))
        return { holds: false, onStart, onBreaking, reason: `It only works while every ${singular(measure.table)} has a different ${measure.column}. With equal ones it gives ${pick(even, cell)}, not ${pick(evenWant, cell)}.` };
      if (!steady(even, await answerOn(run, rewrite, evenBreaking), held ? await answerOn(run, original, evenBreaking) : evenWant))
        return { holds: false, onStart, onBreaking, reason: `The rewrite still moves when every ${singular(measure.table)} has the same ${measure.column}.` };
    }
    return { holds: true, onStart, onBreaking, reason: `Same table, rewritten query: the answer stays at ${pick(onBreaking, cell)}.` };
  } catch (err) {
    return { holds: false, reason: `The rewrite did not run: ${(err as Error).message.split("\n")[0]}` };
  }
}

/** DuckDB's error in words for someone who does not know which tables are here. */
export function explain(message: string, tables: Table[]): string {
  const first = message.split("\n")[0];
  const have = tables.map((t) => `${t.name} (${t.columns.map((c) => c.name).join(", ")})`).join(" and ");
  const table = /Table with name "?([\w.]+)"? does not exist/i.exec(first)?.[1];
  if (table) return `There is no table called ${table} here. Try your query on ${have}.`;
  const column = /(?:column|Column) (?:named |with name )?"?([\w.]+)"? (?:not found|does not exist)/i.exec(first)?.[1] ?? /does not have a column named "?(\w+)"?/i.exec(first)?.[1];
  if (column) return `There is no column called ${column} here. The tables are ${have}.`;
  return `DuckDB could not run this query: ${first}`;
}
