// Reads a CSV the way people export them: quotes, commas inside fields, empty cells, $ and thousands separators, dates.
// Runs in the browser tab. What it could not read plainly is said in `notes`, never guessed in silence.

export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const MAX_FILES = 4;
const MAX_COLUMNS = 200;

export type CsvColumn = { name: string; type: string };
export type CsvTable = {
  name: string;
  columns: CsvColumn[];
  rows: number;
  notes: string[];
  /** The same rows as clean CSV, one form for every type, for DuckDB to load. No header. */
  text: string;
};

/** A reason a file was turned down, in words for the person who dropped it. */
export class CsvError extends Error {}

/** orders (1).csv becomes orders. The name is what the query has to use. */
export function tableName(file: string): string {
  const base = file.replace(/^.*[\\/]/, "").replace(/\.(csv|tsv|txt)$/i, "").replace(/\s*\(\d+\)$/, "");
  const s = base.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
  return !s ? "table_1" : /^\d/.test(s) ? `t_${s}` : s;
}

/** Bytes to text: UTF-8, UTF-16 with its mark, or the old Windows code page. */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

function delimiterOf(text: string): string {
  let quoted = false;
  const seen: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "\n") break;
    else if (!quoted && c in seen) seen[c]++;
  }
  return Object.entries(seen).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** Every record as raw cells. A quoted field may hold the delimiter, a line break and "" for one quote. */
function records(text: string, delim: string, file: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  const end = () => {
    if (row.length > 1 || row[0].trim() !== "") out.push(row);
    row = [];
    if (out.length > MAX_ROWS + 1) throw new CsvError(`${file} has more than ${MAX_ROWS.toLocaleString("en-US")} rows. Cut it down and drop it again.`);
  };
  while (i <= n) {
    let cell = "";
    if (text[i] === '"') {
      const from = out.length + 1;
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) throw new CsvError(`${file} has a quote that never closes, in record ${from}.`);
        cell += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i++;
      }
    }
    let j = i;
    while (j < n && text[j] !== delim && text[j] !== "\n" && text[j] !== "\r") j++;
    cell += text.slice(i, j);
    row.push(cell);
    i = j;
    if (text[i] === delim) { i++; continue; }
    if (i >= n) { end(); break; }
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    i++;
    if (i >= n) { end(); break; }
    end();
  }
  return out;
}

const two = (s: string | number) => String(s).padStart(2, "0");
const isDay = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const TIME = "(?:[T ](\\d{1,2}):(\\d{2})(?::(\\d{2})(\\.\\d{1,6})?\\d*)?\\s*([AaPp][Mm])?\\s*(Z|UTC|[+-]\\d{2}:?\\d{0,2})?)?";
const ISO = new RegExp(`^(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})${TIME}$`);
const SLASH = new RegExp(`^(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{4})${TIME}$`);
const NUMBER = /^[-+]?[$€£₹]?\s?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\([$€£₹]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\)$/;
const COMMA_DECIMAL = /^[-+]?[$€£₹]?\s?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?\s?€?$/;
const isNull = (v: string) => v === "" || v === "NULL" || v === "null" || v === "\\N";

type Read = { type: string; as: (v: string) => string; note?: string };

/** The time part of a date match, or null when the clock is impossible. */
function clock(m: RegExpExecArray): string | null {
  if (m[4] === undefined) return "";
  let h = Number(m[4]);
  const half = m[8]?.toLowerCase();
  if (half) { if (h < 1 || h > 12) return null; h = (h % 12) + (half === "pm" ? 12 : 0); }
  return h > 23 || Number(m[5]) > 59 || Number(m[6] ?? 0) > 59 ? null : ` ${two(h)}:${m[5]}:${m[6] ?? "00"}${m[7] ?? ""}`;
}

function dates(name: string, values: string[]): Read | null {
  const iso = ISO.test(values[0]);
  const re = iso ? ISO : SLASH;
  let timed = false, zoned = false, dayFirst = false, monthFirst = false;
  for (const v of values) {
    const m = re.exec(v);
    if (!m) return null;
    const t = clock(m);
    if (t === null) return null;
    if (t) timed = true;
    if (m[9]) zoned = true;
    if (iso) { if (!isDay(+m[1], +m[2], +m[3])) return null; continue; }
    if (+m[1] > 12) dayFirst = true;
    if (+m[2] > 12) monthFirst = true;
  }
  if (dayFirst && monthFirst) return null;
  const read = (v: string) => {
    const m = re.exec(v)!;
    const [y, mo, d] = iso ? [m[1], m[2], m[3]] : dayFirst ? [m[3], m[2], m[1]] : [m[3], m[1], m[2]];
    return { ok: isDay(+y, +mo, +d), s: `${y}-${two(mo)}-${two(d)}${timed ? clock(m) || " 00:00:00" : ""}` };
  };
  if (!iso && !values.every((v) => read(v).ok)) return null;
  const notes = [
    iso ? "" : `${name} read as ${dayFirst ? "day/month/year" : "month/day/year"}${dayFirst || monthFirst ? "" : ", which these values do not settle"}`,
    zoned ? `${name}: time zone marks dropped` : "",
  ].filter(Boolean);
  return { type: timed ? "TIMESTAMP" : "DATE", as: (v) => read(v).s, note: notes.join(". ") || undefined };
}

function numbers(name: string, values: string[], delim: string): Read | null {
  const comma = delim === ";" && values.some((v) => /,\d{1,2}(\s?€)?$/.test(v) || /\d\.\d{3}(,|$)/.test(v)) && values.every((v) => COMMA_DECIMAL.test(v));
  if (!comma && !values.every((v) => NUMBER.test(v))) return null;
  const bare = (v: string) => {
    const s = (comma ? v.replace(/\./g, "").replace(",", ".") : v).replace(/[$€£₹,\s+]/g, "");
    return s.startsWith("(") ? `-${s.slice(1, -1)}` : s;
  };
  let scale = 0, whole = 0, zero = false;
  for (const v of values) {
    const [w, f = ""] = bare(v).replace("-", "").split(".");
    if (w.length > 1 && w.startsWith("0")) zero = true;
    scale = Math.max(scale, f.length);
    whole = Math.max(whole, w.length);
  }
  if (zero || (!scale && whole > 18)) return null; // 00123 is a code, not a number
  const type = !scale ? "BIGINT" : scale <= 6 && whole <= 12 ? `DECIMAL(18,${scale})` : "DOUBLE";
  const changed = comma ? "comma read as the decimal point" : values.some((v) => /[$€£₹,(]/.test(v)) ? "read as numbers, without the $ and commas" : "";
  return { type, as: bare, note: changed ? `${name}: ${changed}` : undefined };
}

function typeOf(name: string, values: string[], delim: string): Read {
  const text: Read = { type: "VARCHAR", as: (v) => v };
  if (!values.length) return { ...text, note: `${name} is empty` };
  if (values.every((v) => /^(true|false)$/i.test(v))) return { type: "BOOLEAN", as: (v) => v.toLowerCase() };
  return numbers(name, values, delim) ?? dates(name, values) ?? text;
}

export function readCsv(raw: string, file: string): CsvTable {
  const text = raw.replace(/^\uFEFF/, "");
  if (/^PK\u0003\u0004/.test(text) || text.slice(0, 4000).includes("\0")) throw new CsvError(`${file} is not a CSV file. Save the sheet as CSV first.`);
  if (!text.trim()) throw new CsvError(`${file} is empty.`);
  const delim = delimiterOf(text);
  const [head, ...rows] = records(text, delim, file);
  if (!rows.length) throw new CsvError(`${file} has a header line and no rows.`);
  if (head.length > MAX_COLUMNS) throw new CsvError(`${file} has ${head.length} columns. The limit is ${MAX_COLUMNS}.`);

  const taken = new Set<string>();
  const names = head.map((h, i) => {
    const base = h.trim().replace(/\s+/g, " ") || `column_${i + 1}`;
    let name = base;
    for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base}_${k}`;
    taken.add(name.toLowerCase());
    return name;
  });
  let short = 0;
  rows.forEach((r, i) => {
    if (r.length > names.length && r.slice(names.length).some((c) => c.trim() !== ""))
      throw new CsvError(`${file}: row ${(i + 2).toLocaleString("en-US")} has ${r.length} cells and the header has ${names.length}. A field with a comma in it needs quotes.`);
    if (r.length < names.length) short++;
  });

  const notes: string[] = [];
  const reads = names.map((name, c) => {
    const values: string[] = [];
    for (const r of rows) { const v = (r[c] ?? "").trim(); if (!isNull(v)) values.push(v); }
    const read = typeOf(name, values, delim);
    if (read.note) notes.push(read.note);
    return read;
  });
  if (short) notes.push(`${short.toLocaleString("en-US")} short ${short === 1 ? "row" : "rows"} filled with empty cells`);
  const clean = rows.map((r) =>
    reads.map((read, c) => {
      const cell = r[c] ?? "", v = cell.trim();
      if (isNull(v)) return "";
      const s = read.type === "VARCHAR" ? cell : read.as(v);
      return read.type === "VARCHAR" ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(","),
  );
  // One empty column alone would leave blank lines, which a CSV reader skips.
  const lines = names.length === 1 ? clean.map((l) => l || '""') : clean;
  return { name: tableName(file), columns: names.map((name, i) => ({ name, type: reads[i].type })), rows: rows.length, notes, text: lines.join("\n") + "\n" };
}
