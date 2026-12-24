import { beforeAll, describe, expect, test } from "vitest";
import { answerOn, checkBetweenEnd, checkFanOut, checkNotInNull, runChecks, show, verifyFix, type Run } from "../lib/checks";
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
    expect(r.sentence).toBe("Order 7 has 2 shipments, so it was counted twice.");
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
