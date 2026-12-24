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
};

type Node = Record<string, unknown>;
type Ref = { table: string; column: string };

const lit = (v: Cell) =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const clean = (q: string) => q.trim().replace(/;+\s*$/, "");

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
  return run(`SELECT COLUMNS(*)::VARCHAR FROM (${clean(query)}) AS double_count_q`);
}

export async function answerOn(run: Run, query: string, tables: Table[]): Promise<Answer> {
  await loadTables(run, tables);
  return answer(run, query);
}

export const same = (a: Answer, b: Answer) => JSON.stringify(a.rows) === JSON.stringify(b.rows);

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

function walk(node: unknown, visit: (n: Node, parent: Node | null) => void, parent: Node | null = null) {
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

const singular = (s: string) => s.replace(/ies$/i, "y").replace(/s$/i, "");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const times = (n: number) => (n === 2 ? "twice" : `${n} times`);
const money = (column: string, v: Cell) =>
  /amount|price|total|revenue|cost|paid/i.test(column) ? `$${v}` : String(v);

// Check 1: a second row on the many side of a join.
export async function checkFanOut(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "fan-out" as const;
  const ast = await parse(run, query);
  const shape = shapeOf(ast, tables);
  if (shape.tables.length < 2)
    return { check, status: "not-applicable", sentence: "The query reads one table, so no join can repeat a row." };

  const measures: (Ref & { fn: string })[] = [];
  const links: [Ref, Ref][] = [];
  walk(ast, (n) => {
    const fn = typeof n.function_name === "string" ? n.function_name.toLowerCase() : "";
    if (n.class === "FUNCTION" && ["sum", "count", "avg"].includes(fn) && !n.distinct) {
      walk(n.children, (c) => {
        const ref = resolve(c, shape, tables);
        if (ref) measures.push({ ...ref, fn });
      });
    }
    if (n.type === "COMPARE_EQUAL" && n.left && n.right) {
      const a = resolve(n.left as Node, shape, tables);
      const b = resolve(n.right as Node, shape, tables);
      if (a && b && a.table !== b.table) links.push([a, b]);
    }
  });
  // COUNT(*) names no column. It is read as a count of the first table in its FROM.
  walk(ast, (n) => {
    if (n.type !== "SELECT_NODE") return;
    let first = n.from_table as Node | undefined;
    while (first?.type === "JOIN") first = first.left as Node | undefined;
    const table = first?.type === "BASE_TABLE" ? shape.aliases.get(String(first.table_name).toLowerCase()) : undefined;
    if (!table) return;
    const scan = (x: unknown) => {
      if (Array.isArray(x)) return x.forEach(scan);
      if (!x || typeof x !== "object") return;
      const f = x as Node;
      if (f.type === "SELECT_NODE") return; // a subquery counts its own FROM
      const fn = typeof f.function_name === "string" ? f.function_name.toLowerCase() : "";
      const args = Array.isArray(f.children) ? (f.children as Node[]) : [];
      const star = fn === "count_star" || (fn === "count" && !f.distinct && args.length > 0 && args.every((c) => c.class === "CONSTANT"));
      if (f.class === "FUNCTION" && star) measures.push({ table, column: "*", fn: "count" });
      else Object.values(f).forEach(scan);
    };
    scan([n.select_list, n.having, n.qualify, n.modifiers]);
  });
  if (!measures.length)
    return { check, status: "not-applicable", sentence: "The query has no SUM, COUNT or AVG that can be tied to one table." };

  const measured = new Set(measures.map((m) => m.table));
  const others = shape.tables.filter((t) => !measured.has(t));
  if (!others.length)
    return { check, status: "not-applicable", sentence: "Every joined table feeds a total, so a new row is meant to move the answer." };

  // A table joined on its own id is the one side of the join. A second row with
  // the same id is not a change that can happen, so it is not tried.
  const joinColsOf = (name: string) => links.flat().filter((r) => r.table === name).map((r) => r.column);
  const tried = others.filter((name) => !joinColsOf(name).some((c) => c.toLowerCase() === "id"));
  if (!tried.length)
    return { check, status: "not-applicable", sentence: `${cap(others.join(" and "))} ${others.length === 1 ? "is" : "are"} joined on ${others.length === 1 ? "its" : "their"} own id, so no second row can be added there.` };

  const before = await answerOn(run, query, tables);
  for (const name of tried) {
    const t = tableOf(tables, name);
    const joinCols = joinColsOf(name);
    for (const row of t.rows) {
      const added = newRowFrom(t, row, joinCols);
      const breakingTables = withRow(tables, name, added);
      const after = await answerOn(run, query, breakingTables);
      if (same(before, after)) continue;

      let sentence = `One more row in ${name} moved the answer from ${show(before)} to ${show(after)}, but no total in the query comes from ${name}.`;
      const link = links.find(([a, b]) => (a.table === name && measured.has(b.table)) || (b.table === name && measured.has(a.table)));
      if (link) {
        const [mine, theirs] = link[0].table === name ? link : [link[1], link[0]];
        const key = added[colIndex(t, mine.column)];
        const n = breakingTables.find((x) => x.name === name)!.rows.filter((r) => r[colIndex(t, mine.column)] === key).length;
        const m = tableOf(tables, theirs.table);
        const measure = measures.find((x) => x.table === theirs.table)!;
        const hit = m.rows.find((r) => r[colIndex(m, theirs.column)] === key);
        if (hit && measure.fn !== "count") {
          sentence = `${cap(singular(m.name))} ${key} has ${n} ${n === 1 ? singular(name) : name}, so its ${money(measure.column, hit[colIndex(m, measure.column)])} was counted ${times(n)}.`;
        } else if (hit) {
          sentence = `${cap(singular(m.name))} ${key} has ${n} ${n === 1 ? singular(name) : name}, so it was counted ${times(n)}.`;
        }
      }
      return { check, status: "broken", sentence, before, after, added: { table: name, row: added }, breakingTables };
    }
  }
  return { check, status: "holds", before, sentence: `A second row was added to ${tried.join(" and ")} for each key in turn. The answer stayed at ${show(before)}.` };
}

// Check 2: one NULL inside a NOT IN list.
export async function checkNotInNull(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "not-in-null" as const;
  const ast = await parse(run, query);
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

// Check 3: a row at midnight on the end date of a BETWEEN.
export async function checkBetweenEnd(run: Run, query: string, tables: Table[]): Promise<CheckResult> {
  const check = "between-end" as const;
  const ast = await parse(run, query);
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

/** A rewrite is shown only if it gives the old answer on the starting table and does not move on the breaking table. */
export async function verifyFix(run: Run, original: string, rewrite: string, start: Table[], breaking: Table[]): Promise<FixResult> {
  try {
    const want = await answerOn(run, original, start);
    const onStart = await answerOn(run, rewrite, start);
    const onBreaking = await answerOn(run, rewrite, breaking);
    if (!same(want, onStart))
      return { holds: false, onStart, onBreaking, reason: `The rewrite gives ${show(onStart)} on the starting table. The query gave ${show(want)}.` };
    if (!same(onStart, onBreaking))
      return { holds: false, onStart, onBreaking, reason: `The rewrite still moves: ${show(onStart)} became ${show(onBreaking)} on the breaking table.` };
    return { holds: true, onStart, onBreaking, reason: `Same table, rewritten query: the answer stays at ${show(onBreaking)}.` };
  } catch (err) {
    return { holds: false, reason: `The rewrite did not run: ${(err as Error).message.split("\n")[0]}` };
  }
}
