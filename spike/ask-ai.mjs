// What if you just ask an AI whether its SQL is right? The same 16 everyday queries Double Count is tested on
// (spike/everyday.json, from test/checks.test.ts): 10 can count an order twice, 6 cannot.
//   node --env-file=.env.local spike/ask-ai.mjs      writes spike/ask-ai.json
//
// Written down before the run (2026-12-24):
// - Two models, once each, no retries: claude-haiku-5-5, which this page uses, and claude-opus-5-5, a much bigger one.
// - Two questions. "plain" is what people type. "told" names the exact bug and says an order can have two shipments,
//   which is more help than Double Count gets.
// - Caught: a wrong query called WRONG. False alarm: a right query called WRONG. Anything unclear counts as not caught.
// - The result is published whichever way it goes.
import { readFileSync, writeFileSync } from "node:fs";
const queries = JSON.parse(readFileSync(new URL("everyday.json", import.meta.url), "utf8"));
const TABLES = `orders(id INTEGER, customer TEXT, amount INTEGER)
shipments(id INTEGER, order_id INTEGER, carrier TEXT)`;
const ASK = {
  plain: (q) => `These are my tables:\n${TABLES}\n\nAn AI wrote this SQL for me:\n${q}\n\nIs it right? Start your answer with RIGHT or WRONG.`,
  told: (q) => `These are my tables:\n${TABLES}\nOne order can have more than one shipment.\n\nAn AI wrote this SQL for me:\n${q}\n\nCan it count the same order more than once and give a wrong number with no error? Start your answer with WRONG if it can, or RIGHT if it cannot.`,
};
const key = (process.env.ANTHROPIC_API_KEY ?? "").trim();
async function ask(model, text) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: "user", content: text }] }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(`${model} ${r.status} ${d?.error?.message ?? ""}`);
  return { text: d.content.filter((b) => b.type === "text").map((b) => b.text).join(""), tokens: [d.usage.input_tokens, d.usage.output_tokens] };
}
const rows = [];
for (const model of ["claude-haiku-5-5", "claude-opus-5-5"])
  for (const kind of ["plain", "told"]) {
    const got = await Promise.all(queries.map(async (q) => ({ q, a: await ask(model, ASK[kind](q.sql)) })));
    const said = got.map(({ q, a }) => ({ name: q.name, wrong: q.wrong, said: /^\W*(RIGHT|WRONG)\b/i.exec(a.text)?.[1]?.toUpperCase() ?? "UNCLEAR", answer: a.text.slice(0, 400), tokens: a.tokens }));
    const caught = said.filter((x) => x.wrong && x.said === "WRONG").length, alarms = said.filter((x) => !x.wrong && x.said === "WRONG").length;
    rows.push({ model, question: kind, caught, of: 10, falseAlarms: alarms, ofRight: 6, said });
    console.log(model.padEnd(17), kind.padEnd(6), `caught ${caught} of 10, false alarms ${alarms} of 6`, "| missed:", said.filter((x) => x.wrong && x.said !== "WRONG").map((x) => x.name).join("; "), "| alarms:", said.filter((x) => !x.wrong && x.said === "WRONG").map((x) => x.name).join("; "));
  }
writeFileSync(new URL("ask-ai.json", import.meta.url), JSON.stringify({ when: new Date().toISOString(), rows }, null, 1));
