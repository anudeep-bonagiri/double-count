// The belt: the listed lines turned into cartons. One line is one carton, and the
// counter steps by the carton's amount when the eye counts it. Nothing here is drawn
// unless the lines came from a real run and foot to the real answer (the page checks that).
import { buildRows, type Line } from "./lines";

export type BeltStage = "ready" | "broken" | "fixed";
export type BeltBox = {
  id: string;
  key: string;
  detail: string | null;
  amount: number; // what the counter steps by when this carton is counted
  len: number; // 1 is the longest whole carton; an order cut in two gets two halves
  counted: boolean; // the eye counts it in this run
  flagged: boolean; // this carton is the one that moved the total
  again: boolean; // counted, and a carton with the same key was already counted
  ghost: boolean; // it was on the belt as written and is missing in this run
  added: boolean; // it came from the one added row
  tied: boolean; // strapped to the carton in front of it (same key, fixed run)
};

const COL: Record<BeltStage, 0 | 1 | 2> = { ready: 0, broken: 1, fixed: 2 };

/** The cartons for one run, front of the belt first. Null when the lines cannot be listed. */
export function beltBoxes(stage: BeltStage, c1: Line[] | null, c2: Line[] | null, c3: Line[] | null): BeltBox[] | null {
  if (!c1 || (stage !== "ready" && !c2) || (stage === "fixed" && !c3)) return null;
  const col = COL[stage];
  const rows = buildRows(c1, col >= 1 ? c2 : null, col >= 2 ? c3 : null)
    // In the fixed run a carton rides the belt if it was on the breaking table or the fix counts it.
    .filter((r) => col < 2 || r.c[1] !== null || r.c[2] !== null);

  // A carton that came from the added row rides right behind the carton it was cut from.
  const ordered: typeof rows = [];
  for (const r of rows) {
    let at = -1;
    if (r.added) ordered.forEach((o, i) => { if (o.key === r.key) at = i; });
    if (at >= 0) ordered.splice(at + 1, 0, r);
    else ordered.push(r);
  }

  const base = (r: (typeof rows)[number]) => Number(r.c.find((v) => v !== null));
  if (ordered.some((r) => !Number.isFinite(base(r)))) return null;
  const longest = Math.max(...ordered.map((r) => Math.abs(base(r))), 0) || 1;
  const seen = new Map<string, number>();

  return ordered.map((r, i) => {
    const n = seen.get(r.key) ?? 0;
    seen.set(r.key, n + 1);
    const counted = r.c[col] !== null;
    const siblings = ordered.filter((o) => o.key === r.key).length;
    return {
      id: `${r.key}|${r.detail ?? ""}|${n}`,
      key: r.key,
      detail: r.detail,
      amount: Number(r.c[col] ?? base(r)),
      len: Math.max(Math.abs(base(r)) / longest / siblings, 0.2),
      counted,
      flagged: stage === "broken" && (r.c[0] === null) !== (r.c[1] === null),
      again: counted && ordered.slice(0, i).some((o) => o.key === r.key && o.c[col] !== null),
      ghost: stage === "broken" && r.c[1] === null,
      added: r.added,
      tied: stage === "fixed" && i > 0 && ordered[i - 1].key === r.key,
    };
  });
}

/** What the counter reads after every counted carton has passed. */
export const beltTotal = (boxes: BeltBox[]) => boxes.reduce((a, b) => a + (b.counted ? b.amount : 0), 0);
