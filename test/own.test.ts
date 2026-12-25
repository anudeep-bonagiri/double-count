import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import { CsvError, decode, readCsv, tableName, type CsvTable } from "../lib/csv";
import { checkOwn, explainOwn, figure, guessJoins, headline, loadOwn, type Choices, type Engine } from "../lib/own";
import { answerOn, show } from "../lib/checks";
import { samples } from "../lib/samples";
import { nodeDb } from "./engine";

let db: Engine;
beforeAll(async () => { db = await nodeDb(); }, 60000);

const sampleFile = (n: string) => readCsv(readFileSync(new URL(`../public/sample/${n}.csv`, import.meta.url), "utf8"), `${n}.csv`);
const billing = () => [sampleFile("invoices"), sampleFile("payments")];

// A clinic, a shop and a subscription list: nothing here is shaped like the page's own sample tables.
const clinic = () => [
  readCsv("patient_id,name,city,balance\n1,Ana,Waco,50.00\n2,Ben,Waco,0.00\n3,Cleo,Tyler,75.50\n4,Dov,Tyler,20.00\n", "patients.csv"),
  readCsv("visit_id,patient_id,seen_at,charge\n11,1,2026-03-01 09:00:00,100.00\n12,1,2026-03-09 10:30:00,140.00\n13,2,2026-03-31 15:20:00,90.00\n14,3,2026-04-02 08:10:00,60.00\n", "visits.csv"),
  readCsv("note_id,visit_id,author,stage\n1,11,Kim,final\n2,11,Lee,draft\n3,12,Kim,final\n4,13,Kim,final\n5,14,Lee,final\n6,14,Lee,draft\n", "notes.csv"),
  readCsv("referral_id,patient_id,source\n1,1,web\n2,,friend\n", "referrals.csv"),
];
const shop = () => [
  readCsv("sku,title,unit_price\nA1,Mug,8.00\nB2,Lamp,40.00\nC3,Rug,120.00\n", "products.csv"),
  readCsv("line_id,basket_id,sku,qty\n1,900,A1,2\n2,900,B2,1\n3,901,A1,1\n4,902,C3,1\n5,902,A1,4\n", "lines.csv"),
  readCsv("basket_id,shopper,total,tip\n900,Ira,56.00,5\n901,Jo,8.00,1\n902,Kai,152.00,9\n", "baskets.csv"),
  readCsv("label_id,basket_id,tag\n1,900,gift\n2,900,rush\n3,901,gift\n4,902,rush\n", "labels.csv"),
];
const checked = async (tables: CsvTable[], q: string, choices?: Choices) => { await loadOwn(db, tables); return checkOwn(db.run, q, tables, choices); };
const said = async (tables: CsvTable[], q: string, choices?: Choices) => { const r = await checked(tables, q, choices); return { r, ...headline(r) }; };

describe("wrong queries on tables that are not the sample's", () => {
  const wrong: [string, () => CsvTable[], string, string, [string, string, string | undefined]][] = [
    ["billed total over a payments join", billing, "SELECT SUM(i.amount) AS billed FROM invoices i JOIN payments p ON p.invoice_id = i.invoice_id", "Invoice 103 has 3 payments, so its 2,600.00 was counted 3 times.", ["11,860.00", "14,460.00", "5,680.00"]],
    ["USING instead of ON", billing, "SELECT SUM(amount) AS billed FROM invoices JOIN payments USING (invoice_id)", "Invoice 103 has 3 payments, so its 2,600.00 was counted 3 times.", ["11,860.00", "14,460.00", "5,680.00"]],
    ["by customer, next to a total that is right", billing, "SELECT i.customer, SUM(i.amount) AS billed, SUM(p.paid) AS paid FROM invoices i LEFT JOIN payments p ON i.invoice_id = p.invoice_id GROUP BY i.customer ORDER BY billed DESC", "Invoice 103 has 3 payments, so its 2,600.00 was counted 3 times.", ["7,800.00", "10,400.00", "2,600.00"]],
    ["inside a WITH, shown by a second SELECT", clinic, "WITH t AS (SELECT p.city, SUM(p.balance) AS owed FROM patients p JOIN visits v ON v.patient_id = p.patient_id GROUP BY p.city) SELECT city, owed FROM t ORDER BY owed DESC", "Patient 1 has 2 visits, so its 50.00 was counted twice.", ["100.00", "150.00", "50.00"]],
    ["the total sits outside the WITH that joins", clinic, "WITH t AS (SELECT v.visit_id, v.charge, n.author FROM visits v JOIN notes n ON n.visit_id = v.visit_id) SELECT SUM(charge) AS charges FROM t", "Visit 11 has 2 notes, so its 100.00 was counted twice.", ["550.00", "650.00", "390.00"]],
    ["three tables deep", clinic, "SELECT p.city, SUM(v.charge) AS charges FROM patients p JOIN visits v ON v.patient_id = p.patient_id JOIN notes n ON n.visit_id = v.visit_id GROUP BY p.city", "Visit 11 has 2 notes, so its 100.00 was counted twice.", ["430.00", "530.00", "330.00"]],
    ["a filtered table joined after a WITH", shop, "WITH big AS (SELECT * FROM baskets WHERE total > 10) SELECT SUM(b.total) AS sales FROM big b JOIN lines l ON l.basket_id = b.basket_id", "Basket 900 has 2 lines, so its 56.00 was counted twice.", ["416.00", "472.00", "208.00"]],
    ["COUNT(*) that says it counts baskets", shop, "SELECT COUNT(*) AS baskets FROM baskets b JOIN lines l ON l.basket_id = b.basket_id", "Basket 900 has 2 lines, so it was counted twice.", ["5", "6", "3"]],
    ["an average pulled up by repeats", shop, "SELECT AVG(b.total) AS avg_sale FROM baskets b JOIN lines l ON l.basket_id = b.basket_id", "Basket 900 has 2 lines, so its 56.00 was averaged in twice.", ["84.8", "80", "72"]],
    ["quantity times price, repeated by a third table", shop, "SELECT SUM(l.qty * p.unit_price) AS revenue FROM baskets b JOIN lines l ON l.basket_id = b.basket_id JOIN products p ON p.sku = l.sku JOIN labels g ON g.basket_id = b.basket_id", "Line 1 is joined to 2 labels, so its 16.00 was counted twice.", ["272.00", "328.00", "216.00"]],
    ["NOT IN over a column with an empty cell", clinic, "SELECT COUNT(*) AS not_referred FROM patients WHERE patient_id NOT IN (SELECT patient_id FROM referrals)", "patient_id is empty in 1 row of referrals, so NOT IN matched nothing.", ["3", "0", undefined]],
    ["BETWEEN that stops at the first second of the last day", clinic, "SELECT SUM(charge) AS march FROM visits WHERE seen_at BETWEEN '2026-03-01' AND '2026-03-31'", "A row at 2026-03-31 00:00:00 is counted, and the same row one second later is not.", ["140.00", "240.00", undefined]],
  ];
  test.each(wrong)("%s", async (_, tables, q, sentence, numbers) => {
    const h = await said(tables(), q);
    expect(h.text).toBe(sentence);
    expect(h.state).toBe("broken");
    expect([h.finding!.before, h.finding!.after, h.finding!.once]).toEqual(numbers);
  });
});

describe("correct queries on the same tables raise no alarm", () => {
  const right: [string, () => CsvTable[], string][] = [
    ["payments added up over the join", billing, "SELECT SUM(p.paid) AS paid FROM invoices i JOIN payments p ON p.invoice_id = i.invoice_id"],
    ["EXISTS instead of a join", billing, "SELECT SUM(amount) AS billed FROM invoices i WHERE EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.invoice_id)"],
    ["payments summed before the join", billing, "SELECT SUM(i.amount) AS billed, SUM(p.paid) AS paid FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(paid) AS paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.invoice_id"],
    ["COUNT(DISTINCT) over the join", billing, "SELECT COUNT(DISTINCT i.invoice_id) AS paid_invoices FROM invoices i JOIN payments p ON p.invoice_id = i.invoice_id"],
    ["visits by city, looked up from patients", clinic, "SELECT p.city, SUM(v.charge) AS charges, COUNT(*) AS visits FROM visits v JOIN patients p ON p.patient_id = v.patient_id GROUP BY p.city"],
    ["one final note per visit", clinic, "SELECT SUM(v.charge) AS charges FROM visits v JOIN notes n ON n.visit_id = v.visit_id WHERE n.stage = 'final'"],
    ["one final note per visit, filtered in the ON", clinic, "SELECT SUM(v.charge) AS charges FROM visits v JOIN notes n ON n.visit_id = v.visit_id AND n.stage = 'final'"],
    ["one final note per visit, filtered outside the WITH", clinic, "WITH t AS (SELECT v.charge, n.stage FROM visits v JOIN notes n ON n.visit_id = v.visit_id) SELECT SUM(charge) AS charges FROM t WHERE stage = 'final'"],
    ["one row per tag", shop, "SELECT g.tag, SUM(b.total) AS sales FROM baskets b JOIN labels g ON g.basket_id = b.basket_id GROUP BY g.tag"],
    ["quantity times price", shop, "SELECT SUM(l.qty * p.unit_price) AS revenue FROM lines l JOIN products p ON p.sku = l.sku"],
    ["a price added once per line sold", shop, "SELECT p.title, SUM(p.unit_price) AS sold FROM products p JOIN lines l ON l.sku = p.sku GROUP BY p.title"],
    ["lines counted per basket", shop, "SELECT b.shopper, COUNT(l.line_id) AS lines FROM baskets b LEFT JOIN lines l ON l.basket_id = b.basket_id GROUP BY b.shopper"],
    ["COUNT(*) with no name", shop, "SELECT b.shopper, COUNT(*) FROM baskets b JOIN lines l ON l.basket_id = b.basket_id GROUP BY b.shopper"],
    ["duplicates removed by ROW_NUMBER", clinic, "WITH n AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY visit_id ORDER BY note_id) AS rn FROM notes) SELECT SUM(v.charge) AS charges FROM visits v JOIN n ON n.visit_id = v.visit_id WHERE n.rn = 1"],
    ["duplicates removed by DISTINCT in a WITH", clinic, "WITH t AS (SELECT DISTINCT v.visit_id, v.charge FROM visits v JOIN notes n ON n.visit_id = v.visit_id) SELECT SUM(charge) AS charges FROM t"],
    ["NOT IN that skips the blanks", clinic, "SELECT COUNT(*) AS n FROM patients WHERE patient_id NOT IN (SELECT patient_id FROM referrals WHERE patient_id IS NOT NULL)"],
    ["NOT IN over a column that is never empty", clinic, "SELECT COUNT(*) AS n FROM patients WHERE patient_id NOT IN (SELECT patient_id FROM visits)"],
    ["a half-open month", clinic, "SELECT SUM(charge) AS march FROM visits WHERE seen_at >= '2026-03-01' AND seen_at < '2026-04-01'"],
    ["BETWEEN on plain dates", billing, "SELECT SUM(amount) AS october FROM invoices WHERE issued_on BETWEEN '2026-10-01' AND '2026-10-31'"],
    ["BETWEEN on the day of a timestamp", clinic, "SELECT SUM(charge) AS march FROM visits WHERE CAST(seen_at AS DATE) BETWEEN '2026-03-01' AND '2026-03-31'"],
  ];
  test.each(right)("%s", async (_, tables, q) => {
    const h = await said(tables(), q);
    expect(h.r.findings.filter((f) => f.status === "broken")).toEqual([]);
    expect(h.text).not.toContain("could not follow");
  });
});

describe("what it will not judge, and says so", () => {
  const cases: [string, () => CsvTable[], string, string][] = [
    ["COUNT(*) with a name that points at no table", shop, "SELECT b.shopper, COUNT(*) AS n FROM baskets b JOIN lines l ON l.basket_id = b.basket_id GROUP BY b.shopper", "I can't check this one, because n counts the joined rows, and I can't tell whether you meant baskets or lines. Pick one below."],
    ["a price that may be meant once per sale", shop, "SELECT p.title, SUM(p.unit_price) AS sold FROM products p JOIN lines l ON l.sku = p.sku GROUP BY p.title", "I can't check this one, because one product can match several lines, and sold may be meant to count it each time. Pick one below."],
    ["SUM(DISTINCT)", billing, "SELECT SUM(DISTINCT i.amount) AS billed FROM invoices i JOIN payments p USING (invoice_id)", "I can't check this one, because SUM(DISTINCT ...) hides repeated rows but also drops equal amounts, so no single row can prove it."],
    ["UNION", billing, "SELECT SUM(amount) AS x FROM invoices UNION ALL SELECT SUM(paid) FROM payments", "I can't check this one, because it stacks results with UNION, and I only follow one SELECT at a time."],
    ["a join that matches nothing", billing, "SELECT SUM(i.amount) AS billed FROM invoices i JOIN payments p ON p.payment_id = i.invoice_id", "I can't check this one, because the join and filters leave no rows for billed, so there is nothing to count."],
    ["a different answer every time", billing, "SELECT SUM(amount) * random() AS x FROM invoices", "I can't check this one, because it gives a different answer each time it runs."],
  ];
  test.each(cases)("%s", async (_, tables, q, text) => {
    const h = await said(tables(), q);
    expect([h.state, h.text]).toEqual(["refused", text]);
  });

  test("the visitor's answer to the question decides, both ways", async () => {
    const q = "SELECT p.title, SUM(p.unit_price) AS sold FROM products p JOIN lines l ON l.sku = p.sku GROUP BY p.title";
    const each = await said(shop(), q, { "once:1": "each" });
    expect([each.state, each.finding!.sentence]).toEqual(["holds", "You said sold counts once per line. It does."]);
    const once = await said(shop(), q, { "once:1": "once" });
    expect([once.state, once.text, once.finding!.label]).toEqual(["broken", "Product A1 has 3 lines, so its 8.00 was counted 3 times.", "sold (Mug)"]);
  });

  test("one row each today: no alarm, and the visitor can ask what a second row would do", async () => {
    const tables = () => [readCsv("order_id,amount\n1,10\n2,20\n", "orders.csv"), readCsv("shipment_id,order_id\n7,1\n8,2\n", "shipments.csv")];
    const q = "SELECT SUM(o.amount) AS revenue FROM orders o JOIN shipments s ON s.order_id = o.order_id";
    const now = await said(tables(), q);
    expect([now.state, now.r.asks[0].id]).toEqual(["holds", "many:shipments"]);
    const later = await said(tables(), q, { "many:shipments": "many" });
    expect([later.state, later.text, later.finding!.before, later.finding!.after]).toEqual(["broken", "One more row in shipments for order 1 and its 10 is counted twice.", "30", "40"]);
  });

  test("a table that is not there is never read from the page's samples", async () => {
    await answerOn(db.run, samples[0].query, samples[0].tables);
    await loadOwn(db, billing());
    const e = await checkOwn(db.run, "SELECT SUM(amount) FROM orders", billing()).then(() => null, (x: Error) => x);
    expect(explainOwn(e!.message, billing())).toBe("There is no table called orders here. Yours are invoices, payments.");
    expect(show(await answerOn(db.run, samples[0].query, samples[0].tables))).toBe("300");
  });

  test("a typo, a change to the data and two queries at once are named plainly", async () => {
    await loadOwn(db, billing());
    const why = (q: string) => checkOwn(db.run, q, billing()).then((r) => headline(r).text, (e: Error) => explainOwn(e.message, billing()));
    expect(await why("SELEC nope")).toBe('DuckDB could not run this query: syntax error at or near "SELEC"');
    expect(await why("DELETE FROM payments")).toBe("Only a SELECT can be checked. Paste the query that gives the number.");
    expect(await why("SELECT 1; SELECT 2")).toBe("I can't check this one, because it holds more than one query.");
    expect(await why("SELECT SUM(total) FROM invoices")).toBe("There is no column called total. A name with a space in it needs double quotes.");
  });

  test("the tables are the same after a check as before it", async () => {
    await checked(billing(), "SELECT SUM(i.amount) AS billed FROM invoices i JOIN payments p USING (invoice_id)");
    expect((await checkOwn(db.run, "SELECT COUNT(*) AS n FROM payments", billing())).answer.rows).toEqual([["8"]]);
  });

  test("which column joins which table is worked out from names and values", async () => {
    await loadOwn(db, clinic());
    const joins = await guessJoins(db.run, clinic());
    expect(joins.map((j) => `${j.from.table}.${j.from.column} > ${j.to.table} ${j.several ? "several" : "one"}`)).toEqual(["visits.patient_id > patients several", "referrals.patient_id > patients one", "notes.visit_id > visits several"]);
  });
});

describe("messy CSV files", () => {
  const load = async (text: string, name = "t.csv") => {
    const t = readCsv(text, name);
    await loadOwn(db, [t]);
    return { t, rows: (await checkOwn(db.run, `SELECT * FROM ${t.name}`, [t])).answer.rows };
  };
  test("quotes, commas and line breaks inside fields, empty cells and Windows line ends", async () => {
    const { t, rows } = await load('id,name,note\r\n1,"Lee, Ana","said ""hi"""\r\n2,"two\nlines",\r\n\r\n3,,"x"\r\n');
    expect(rows).toEqual([["1", "Lee, Ana", 'said "hi"'], ["2", "two\nlines", null], ["3", null, "x"]]);
    expect(t.rows).toBe(3);
  });
  test("a header with spaces, a repeat and a blank", async () => {
    const t = readCsv("\uFEFFInvoice ID, Total Due ,Total Due,\n1,5,6,7\n", "x.csv");
    expect(t.columns.map((c) => c.name)).toEqual(["Invoice ID", "Total Due", "Total Due_2", "column_4"]);
    await loadOwn(db, [t]);
    expect((await checkOwn(db.run, 'SELECT SUM("Total Due") AS due FROM x', [t])).answer.rows).toEqual([["5"]]);
  });
  test("thousands separators, currency signs and minus in brackets become exact numbers", async () => {
    const { t, rows } = await load('amount,small,code\n"$1,234.50",0.1,007\n(200.25),0.2,012\n"€3,000",,100\n');
    expect(t.columns.map((c) => c.type)).toEqual(["DECIMAL(18,2)", "DECIMAL(18,1)", "VARCHAR"]);
    expect(rows).toEqual([["1234.50", "0.1", "007"], ["-200.25", "0.2", "012"], ["3000.00", null, "100"]]);
    expect((await checkOwn(db.run, "SELECT SUM(small) AS s FROM t", [t])).answer.rows).toEqual([["0.3"]]);
  });
  test("semicolons with a decimal comma, and tabs", async () => {
    expect((await load("a;b\n1.234,50;x\n10,25;y\n")).rows).toEqual([["1234.50", "x"], ["10.25", "y"]]);
    expect((await load("a\tb\n1\tx, y\n")).rows).toEqual([["1", "x, y"]]);
  });
  test("dates in several shapes, and what is not a date stays text", async () => {
    const { t, rows } = await load("iso,us,eu,stamp,ampm,odd\n2026-01-05,1/25/2026,25.1.2026,2026-01-05T09:30:00Z,1/5/2026 2:05 PM,2026-02-30\n2026-02-06,2/3/2026,3.2.2026,2026-01-06,12/31/2026 12:00 AM,soon\n");
    expect(t.columns.map((c) => c.type)).toEqual(["DATE", "DATE", "DATE", "TIMESTAMP", "TIMESTAMP", "VARCHAR"]);
    expect(rows[0]).toEqual(["2026-01-05", "2026-01-25", "2026-01-25", "2026-01-05 09:30:00", "2026-01-05 14:05:00", "2026-02-30"]);
    expect(rows[1].slice(3, 5)).toEqual(["2026-01-06 00:00:00", "2026-12-31 00:00:00"]);
    expect(t.notes.join(" ")).toContain("eu read as day/month/year");
    expect(readCsv("d\n1/2/2026\n", "d.csv").notes[0]).toBe("d read as month/day/year, which these values do not settle");
  });
  test("files it turns down, each with a reason", () => {
    const why = (text: string, name = "a.csv") => { try { readCsv(text, name); return "read"; } catch (e) { return e instanceof CsvError ? e.message : `crashed: ${e}`; } };
    expect(why("")).toBe("a.csv is empty.");
    expect(why("a,b\n")).toBe("a.csv has a header line and no rows.");
    expect(why("PK\u0003\u0004zip", "book.csv")).toBe("book.csv is not a CSV file. Save the sheet as CSV first.");
    expect(why("a,b\n1,2,3\n")).toBe("a.csv: row 2 has 3 cells and the header has 2. A field with a comma in it needs quotes.");
    expect(why('a,b\n1,"open\n')).toBe("a.csv has a quote that never closes, in record 2.");
    expect(why(`a\n${"1\n".repeat(200_001)}`)).toBe("a.csv has more than 200,000 rows. Cut it down and drop it again.");
  });
  test("file names become table names, and old encodings are read", () => {
    expect(["Orders (1).csv", "2026 sales-report.csv", "/a/b/Item List.CSV", "???.csv"].map(tableName)).toEqual(["orders", "t_2026_sales_report", "item_list", "table_1"]);
    expect(decode(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe("Café");
  });
  test("numbers are printed the way people write them", () => {
    expect(["1234567.50", "1000", "80.0", "INV-7", null, "82.85714285714286"].map(figure)).toEqual(["1,234,567.50", "1,000", "80", "INV-7", "NULL", "82.8571"]);
  });

  test("a 5 MB file with a real double count in it", async () => {
    const orders = ["order_id,customer,created_at,amount"], boxes = ["box_id,order_id,carrier,packed_by,remarks"];
    for (let i = 1; i <= 40_000; i++) orders.push(`${i},"Customer ${i % 900}, Inc",2026-0${1 + (i % 9)}-1${i % 9} 0${i % 9}:15:00,"${(1000 + (i % 50)).toLocaleString("en-US")}.25"`);
    for (let i = 1; i <= 60_000; i++) boxes.push(`${i},${i <= 40_000 ? i : i - 40_000},${i % 2 ? "UPS" : "DHL"},"Packer ${i % 40}","left at the dock, bay ${i % 12}, ""fragile"", signed for by the night shift"`);
    const files = [readCsv(orders.join("\n"), "orders.csv"), readCsv(boxes.join("\n"), "boxes.csv")];
    expect(boxes.join("\n").length).toBeGreaterThan(5_000_000);
    const h = await said(files, "SELECT SUM(o.amount) AS revenue FROM orders o JOIN boxes b ON b.order_id = o.order_id");
    expect([h.text, h.finding!.more]).toEqual(["Order 1 has 2 boxes, so its 1,001.25 was counted twice.", "20,000 of 40,000 orders are counted more than once."]);
    const right = await said(files, "SELECT SUM(o.amount) AS revenue FROM orders o WHERE EXISTS (SELECT 1 FROM boxes b WHERE b.order_id = o.order_id)");
    expect([right.state, figure(right.r.answer.rows[0][0])]).toEqual(["holds", h.finding!.once]);
    const day = await said(files, "SELECT COUNT(*) AS n FROM orders WHERE created_at BETWEEN '2026-01-01' AND '2026-01-18'");
    expect(day.state).toBe("broken");
  }, 60000);
});
