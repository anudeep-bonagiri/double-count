import { beforeAll, describe, expect, test } from "vitest";
import { answerOn, checkBetweenEnd, checkFanOut, checkNotInNull, runChecks, show, verifyFix, explain, type Run } from "../lib/checks";
import { samples } from "../lib/samples";
import { buildRows, footsTo, listLines } from "../lib/lines";
import { beltBoxes, beltTotal } from "../lib/belt";
import { nodeEngine } from "./engine";

let run: Run;
beforeAll(async () => {
  run = await nodeEngine();
}, 60000);

const sample = (id: string) => samples.find((s) => s.id === id)!;

describe("fan-out", () => {
  test("a second shipment moves 300 to 400 and names the order", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    expect(r.status).toBe("broken");
    expect(show(r.before!)).toBe("300");
    expect(show(r.after!)).toBe("400");
    expect(r.added).toEqual({ table: "shipments", row: [3, 7, "UPS"] });
    expect(r.sentence).toBe("Order 7 has 2 shipments, so its $100 was counted twice.");
  });

  test("the saved fix holds on the same breaking table", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    const fix = await verifyFix(run, s.query, s.fix, s.tables, r.breakingTables!);
    expect(fix.holds).toBe(true);
    expect(show(fix.onBreaking!)).toBe("300");
  });

  test("DISTINCT is rejected as a fix: the sum still moves", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    const distinct = "SELECT SUM(amount) AS revenue FROM (SELECT DISTINCT o.id, o.amount, s.id AS sid FROM orders o JOIN shipments s ON s.order_id = o.id)";
    const fix = await verifyFix(run, s.query, distinct, s.tables, r.breakingTables!);
    expect(fix.holds).toBe(false);
  });

  test("a rewrite that changes the starting answer is rejected", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    const fix = await verifyFix(run, s.query, "SELECT 1", s.tables, r.breakingTables!);
    expect(fix.holds).toBe(false);
  });

  test("unqualified columns are resolved from the layout", async () => {
    const s = sample("fan-out");
    const q = "SELECT SUM(amount) FROM orders JOIN shipments ON order_id = orders.id";
    const r = await checkFanOut(run, q, s.tables);
    expect(r.status).toBe("broken");
    expect(r.sentence).toBe("Order 7 has 2 shipments, so its $100 was counted twice.");
  });

  test("a total taken from the many side is left alone", async () => {
    const s = sample("fan-out");
    const q = "SELECT COUNT(s.id) FROM orders o JOIN shipments s ON s.order_id = o.id";
    const r = await checkFanOut(run, q, s.tables);
    expect(r.status).not.toBe("broken");
  });

  test("COUNT(*) over the join is read as a count of the FROM table", async () => {
    const s = sample("fan-out");
    const q = "SELECT COUNT(*) AS n FROM orders o JOIN shipments s ON s.order_id = o.id";
    const r = await checkFanOut(run, q, s.tables);
    expect(r.status).toBe("broken");
    expect(show(r.before!)).toBe("2");
    expect(show(r.after!)).toBe("3");
    expect(r.sentence).toBe("Order 7 has 2 shipments, so it was counted twice. That is right for shipments, wrong for orders.");
    const fix = await verifyFix(run, q, "SELECT COUNT(*) AS n FROM orders o WHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)", s.tables, r.breakingTables!);
    expect(fix.holds).toBe(true);
  });

  test("COUNT(*) from the many side has nothing to add a row to", async () => {
    const s = sample("fan-out");
    const q = "SELECT COUNT(*) FROM shipments s JOIN orders o ON o.id = s.order_id";
    const r = await checkFanOut(run, q, s.tables);
    expect(r.status).toBe("not-applicable");
    expect(r.sentence).toBe("Orders is joined on its own id, so no second row can be added there.");
  });

  test("the fixed query passes the check", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.fix, s.tables);
    expect(r.status).toBe("holds");
  });
});

describe("queries people really paste", () => {
  const shop = samples[0].tables;
  const JOINED = "FROM orders o\nJOIN shipments s ON s.order_id = o.id";

  test("two totals: the revenue is tested on its own, although the count next to it should move", async () => {
    const q = `SELECT SUM(o.amount) AS revenue, COUNT(s.id) AS shipments\n${JOINED}`;
    const r = await checkFanOut(run, q, shop);
    expect(r.status).toBe("broken");
    expect(r.sentence).toBe("Order 7 has 2 shipments, so its $100 was counted twice.");
    expect([r.cell!.name, r.cell!.from, r.cell!.to]).toEqual(["revenue", "300", "400"]);
    const good = "SELECT (SELECT SUM(amount) FROM orders o WHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)) AS revenue, (SELECT COUNT(*) FROM shipments) AS shipments";
    expect((await verifyFix(run, q, good, shop, r.breakingTables!, r)).holds).toBe(true);
    const lazy = `SELECT SUM(o.amount) AS revenue, 2 AS shipments\n${JOINED}`;
    expect((await verifyFix(run, q, lazy, shop, r.breakingTables!, r)).holds).toBe(false);
  });

  test("both totals from the many side: nothing to report", async () => {
    const r = await checkFanOut(run, `SELECT COUNT(s.id) AS a, COUNT(s.carrier) AS b\n${JOINED}`, shop);
    expect(r.status).toBe("not-applicable");
  });

  test("SUM(DISTINCT amount) is rejected: it only works while no two orders cost the same", async () => {
    const r = await checkFanOut(run, samples[0].query, shop);
    const fix = await verifyFix(run, samples[0].query, `SELECT SUM(DISTINCT o.amount) AS revenue\n${JOINED}`, shop, r.breakingTables!, r);
    expect(fix.holds).toBe(false);
    expect(fix.reason).toBe("It only works while every order has a different amount. With equal ones it gives 100, not 200.");
  });

  test("revenue by group names the group and the number that moved", async () => {
    const r = await checkFanOut(run, `SELECT s.carrier, SUM(o.amount) AS revenue\n${JOINED}\nGROUP BY s.carrier`, shop);
    expect(r.status).toBe("broken");
    expect([r.cell!.key, r.cell!.name, r.cell!.from, r.cell!.to]).toEqual(["UPS", "revenue", "100", "200"]);
  });

  test("COUNT(*) AS shipments says what it counts and is left alone", async () => {
    expect((await checkFanOut(run, `SELECT COUNT(*) AS shipments\n${JOINED}`, shop)).status).toBe("not-applicable");
    expect((await checkFanOut(run, `SELECT COUNT(*) AS orders_shipped\n${JOINED}`, shop)).status).toBe("broken");
  });

  test("a code fence, a closing semicolon and a last comment all run", async () => {
    const fenced = "Here is your query:\n```sql\nSELECT SUM(amount) AS n FROM orders;\n```\nIt adds up the orders.";
    for (const q of [fenced, "SELECT SUM(amount) AS n FROM orders; -- total", "SELECT SUM(amount) AS n FROM orders -- total", "SELECT SUM(amount) AS n FROM orders;;\n"])
      expect(show(await answerOn(run, q, shop))).toBe("300");
  });

  test("a table or column that is not here is named, with the ones that are", async () => {
    const say = async (q: string) => answerOn(run, q, shop).then(() => "ran", (e) => explain((e as Error).message, shop));
    expect(await say("SELECT SUM(total) FROM invoices")).toBe("There is no table called invoices here. Try your query on orders (id, customer, amount) and shipments (id, order_id, carrier).");
    expect(await say("SELECT SUM(price) FROM orders")).toContain("There is no column called price here.");
  });
});

// 16 ways people write this, 10 that count an order twice and 6 that do not. The two it misses are listed as missed on purpose.
describe("the fan-out check on 16 everyday queries", () => {
  const J = "FROM orders o JOIN shipments s ON s.order_id = o.id";
  const wrong: [string, string, "caught" | "missed"][] = [
    ["two totals by customer", `SELECT o.customer, SUM(o.amount) AS r, COUNT(*) AS shipments ${J} GROUP BY o.customer`, "caught"],
    ["average", `SELECT AVG(o.amount) AS a ${J}`, "caught"],
    ["inside a WITH", "WITH x AS (SELECT o.id, o.amount FROM orders o JOIN shipments s ON s.order_id = o.id) SELECT SUM(amount) AS t FROM x", "caught"],
    ["left join", "SELECT SUM(o.amount) AS t FROM orders o LEFT JOIN shipments s ON s.order_id = o.id", "caught"],
    ["by carrier, sorted by the total", `SELECT s.carrier, SUM(o.amount) AS r ${J} GROUP BY 1 ORDER BY 2 DESC`, "caught"],
    ["comma join", "SELECT SUM(o.amount) AS t FROM orders o, shipments s WHERE s.order_id = o.id", "caught"],
    ["rounded, next to a count", `SELECT ROUND(SUM(o.amount) / 100.0, 2) AS t, COUNT(DISTINCT s.id) AS c ${J}`, "caught"],
    ["only customers with several rows", `SELECT o.customer, SUM(o.amount) AS t ${J} GROUP BY 1 HAVING COUNT(*) > 1`, "caught"],
    ["a window total", `SELECT o.id, SUM(o.amount) OVER () AS t ${J}`, "missed"],
    ["a total inside CASE", `SELECT SUM(CASE WHEN s.carrier = 'UPS' THEN o.amount ELSE 0 END) AS ups ${J}`, "missed"],
  ];
  const right: [string, string][] = [
    ["distinct orders", `SELECT COUNT(DISTINCT o.id) AS n ${J}`],
    ["the largest order", `SELECT MAX(o.amount) AS m ${J}`],
    ["deduplicated in a WITH", "WITH x AS (SELECT DISTINCT o.id, o.amount FROM orders o JOIN shipments s ON s.order_id = o.id) SELECT SUM(amount) AS t FROM x"],
    ["shipments grouped before the join", "SELECT SUM(o.amount) AS t FROM orders o JOIN (SELECT order_id, COUNT(*) AS c FROM shipments GROUP BY order_id) s ON s.order_id = o.id"],
    ["no join", "SELECT SUM(amount) AS t FROM orders"],
    ["no total", `SELECT * ${J}`],
  ];
  test.each(wrong)("%s", async (_, q, want) => {
    const r = await checkFanOut(run, q, samples[0].tables);
    expect(r.status === "broken" ? "caught" : "missed").toBe(want);
  });
  test.each(right)("%s is left alone", async (_, q) => {
    expect((await checkFanOut(run, q, samples[0].tables)).status).not.toBe("broken");
  });
});

describe("NULL in NOT IN", () => {
  test("one NULL customer_id takes the count from 1 to 0", async () => {
    const s = sample("not-in-null");
    const r = await checkNotInNull(run, s.query, s.tables);
    expect(r.status).toBe("broken");
    expect(show(r.before!)).toBe("1");
    expect(show(r.after!)).toBe("0");
    expect(r.added!.row[1]).toBeNull();
    const fix = await verifyFix(run, s.query, s.fix, s.tables, r.breakingTables!);
    expect(fix.holds).toBe(true);
  });
});

describe("BETWEEN end date", () => {
  test("a row at midnight on the end date is counted, one second later is not", async () => {
    const s = sample("between-end");
    const r = await checkBetweenEnd(run, s.query, s.tables);
    expect(r.status).toBe("broken");
    expect(show(r.before!)).toBe("300");
    expect(show(r.after!)).toBe("400");
    expect(r.added!.row[1]).toBe("2026-12-01 00:00:00");
    const fix = await verifyFix(run, s.query, s.fix, s.tables, r.breakingTables!);
    expect(fix.holds).toBe(true);
  });
});

describe("all three together", () => {
  test("each sample trips only its own check", async () => {
    for (const s of samples) {
      const results = await runChecks(run, s.query, s.tables);
      expect(results.filter((r) => r.status === "broken").map((r) => r.check)).toEqual([s.id]);
    }
  });

  test("a query DuckDB rejects gives a plain error", async () => {
    const s = sample("fan-out");
    await expect(runChecks(run, "SELEC nope", s.tables)).rejects.toThrow();
    expect(show(await answerOn(run, s.query, s.tables))).toBe("300");
  });
});

describe("the listing on the sheet", () => {
  test.each(samples.map((s) => [s.id, s] as const))("%s: the lines foot to the real answer in all three columns", async (_id, s) => {
    const r = (await runChecks(run, s.query, s.tables)).find((x) => x.check === s.id)!;
    expect(footsTo(await listLines(run, s.lines, s.tables), r.before!)).toBe(true);
    const after = await listLines(run, s.lines, r.breakingTables!);
    expect(footsTo(after, r.after!)).toBe(true);
    const fix = await verifyFix(run, s.query, s.fix, s.tables, r.breakingTables!);
    const fixed = await listLines(run, s.fixLines, r.breakingTables!);
    expect(footsTo(fixed, fix.onBreaking!)).toBe(true);
    expect(footsTo(after, fix.onBreaking!)).toBe(false);
  });

  test("order 7 takes two lines once the shipment is added, and one after the fix", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    const rows = buildRows(
      await listLines(run, s.lines, s.tables),
      await listLines(run, s.lines, r.breakingTables!),
      await listLines(run, s.fixLines, r.breakingTables!),
    );
    expect(rows.map((x) => [x.key, x.detail, ...x.c])).toEqual([
      ["order 7", "shipment 1", "100", "100", "100"],
      ["order 8", "shipment 2", "200", "200", "200"],
      ["order 7", "shipment 3", null, "100", null],
    ]);
  });
});

describe("the belt", () => {
  test.each(samples.map((s) => [s.id, s] as const))("%s: the cartons the eye counts add up to the real answer in every run", async (_id, s) => {
    const r = (await runChecks(run, s.query, s.tables)).find((x) => x.check === s.id)!;
    const fix = await verifyFix(run, s.query, s.fix, s.tables, r.breakingTables!);
    const c1 = await listLines(run, s.lines, s.tables);
    const c2 = await listLines(run, s.lines, r.breakingTables!);
    const c3 = await listLines(run, s.fixLines, r.breakingTables!);
    expect(String(beltTotal(beltBoxes("ready", c1, null, null)!))).toBe(show(r.before!));
    expect(String(beltTotal(beltBoxes("broken", c1, c2, null)!))).toBe(show(r.after!));
    expect(String(beltTotal(beltBoxes("fixed", c1, c2, c3)!))).toBe(show(fix.onBreaking!));
    expect(beltBoxes("broken", c1, c2, null)!.filter((b) => b.flagged)).toHaveLength(1);
  });

  test("cutting order 7 gives two half cartons, the second one counted again, and the fix straps them", async () => {
    const s = sample("fan-out");
    const r = await checkFanOut(run, s.query, s.tables);
    const c1 = await listLines(run, s.lines, s.tables);
    const c2 = await listLines(run, s.lines, r.breakingTables!);
    const c3 = await listLines(run, s.fixLines, r.breakingTables!);
    expect(beltBoxes("ready", c1, null, null)!.map((b) => [b.key, b.detail, b.len])).toEqual([
      ["order 7", "shipment 1", 0.5],
      ["order 8", "shipment 2", 1],
    ]);
    expect(beltBoxes("broken", c1, c2, null)!.map((b) => [b.key, b.detail, b.len, b.counted, b.flagged, b.again])).toEqual([
      ["order 7", "shipment 1", 0.25, true, false, false],
      ["order 7", "shipment 3", 0.25, true, true, true],
      ["order 8", "shipment 2", 1, true, false, false],
    ]);
    expect(beltBoxes("fixed", c1, c2, c3)!.map((b) => [b.detail, b.counted, b.tied])).toEqual([
      ["shipment 1", true, false],
      ["shipment 3", false, true],
      ["shipment 2", true, false],
    ]);
  });

  test("no cartons are made up when the lines are missing", () => {
    expect(beltBoxes("ready", null, null, null)).toBeNull();
    expect(beltBoxes("broken", [], null, null)).toBeNull();
  });
});
