// Asks Claude for a rewrite. Only the query text, the table layout and the name of
// the failed check are sent. No rows. The page reruns whatever comes back.
import { NextResponse } from "next/server";
import { makeLimiter, overLimit } from "../../../lib/limit";

const MODEL = "claude-sonnet-5-6";
const MAX_CHARS = 8000;
const allowed = makeLimiter(10);

const HINTS: Record<string, string> = {
  "fan-out": "A join repeats rows of the table the total comes from, so the total is counted more than once.",
  "not-in-null": "A NOT IN subquery can return NULL, which makes NOT IN match nothing.",
  "between-end": "BETWEEN includes the first instant of the end date and nothing after it.",
};

// The page asks this before it offers a rewrite. It never sends the key.
export const dynamic = "force-dynamic";
export function GET() {
  return NextResponse.json({ live: Boolean(process.env.ANTHROPIC_API_KEY) });
}

export async function POST(req: Request) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return NextResponse.json({ error: "Claude could not be asked just now." }, { status: 503 });

  const { query, layout, check } = (await req.json()) as { query: string; layout: string; check: string };
  if (typeof query !== "string" || typeof layout !== "string" || !query || !Object.hasOwn(HINTS, check)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  if (query.length > MAX_CHARS || layout.length > MAX_CHARS) return NextResponse.json({ error: "That query is too long to send." }, { status: 413 });
  if (overLimit(allowed, req)) return NextResponse.json({ error: "Too many rewrites from this network. Try again in ten minutes." }, { status: 429 });

  const prompt = `This DuckDB query has a bug. ${HINTS[check]}

Tables:
${layout}

Query:
${query}

Rewrite the query so the bug is gone. It must return the same columns, and the same answer whenever the bug does not show. Reply with the SQL only, no explanation and no code fence.`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, messages: [{ role: "user", content: prompt }] }),
  });
  if (!res.ok) {
    const why = res.status === 401 ? "the key was refused" : `status ${res.status}`;
    return NextResponse.json({ error: `Claude did not answer: ${why}.` }, { status: 502 });
  }
  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  const text = (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const sql = text.replace(/^\s*```(?:sql)?/i, "").replace(/```\s*$/, "").trim();
  return NextResponse.json({ sql, model: MODEL });
}
