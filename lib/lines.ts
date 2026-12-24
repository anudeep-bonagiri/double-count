// The listing: what the query added, one line per row, before the total is taken.
// Each sample ships its own query with the aggregate removed. The page lists lines
// only when they foot to the real answer, and leaves them blank otherwise.
import { loadTables, type Answer, type Run, type Table } from "./checks";

export type Line = { key: string; detail: string | null; amount: string };

/** Runs a listing query. It must return three columns: key, detail, amount. */
export async function listLines(run: Run, sql: string, tables: Table[]): Promise<Line[]> {
  await loadTables(run, tables);
  const out = await run(sql);
  return out.rows.map((r) => ({ key: r[0] ?? "", detail: r[1], amount: r[2] ?? "0" }));
}

/** True when the listed lines add up to the one number the query gave. */
export function footsTo(lines: Line[], total: Answer): boolean {
  if (total.rows.length !== 1 || total.rows[0].length !== 1) return false;
  const cell = total.rows[0][0];
  if (cell === null) return lines.length === 0;
  const sum = lines.reduce((a, l) => a + Number(l.amount), 0);
  return Number.isFinite(sum) && Math.abs(sum - Number(cell)) < 1e-9;
}

export type SheetRow = { key: string; detail: string | null; c: [string | null, string | null, string | null]; added: boolean };

/** Lays up to three listings side by side, so the same row sits on the same line in each column. */
export function buildRows(c1: Line[] | null, c2: Line[] | null, c3: Line[] | null): SheetRow[] {
  const rows: SheetRow[] = [];
  const put = (col: 0 | 1 | 2, lines: Line[] | null) => {
    for (const l of lines ?? []) {
      let row =
        rows.find((r) => r.c[col] === null && r.key === l.key && r.detail === l.detail) ??
        (l.detail === null ? rows.find((r) => r.c[col] === null && r.key === l.key) : undefined);
      if (!row) {
        row = { key: l.key, detail: l.detail, c: [null, null, null], added: col > 0 };
        rows.push(row);
      }
      row.c[col] = l.amount;
    }
  };
  put(0, c1);
  put(1, c2);
  put(2, c3);
  return rows;
}
