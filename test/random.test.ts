// The same queries over 60 made-up shops of 2 to 20 rows a table, from a fixed seed. Small tables are full of coincidences,
// such as every order happening to have one item, and those are what could fool a guess made from the data.
import { expect, test } from "vitest";
import { readCsv } from "../lib/csv";
import { checkOwn, headline, loadOwn, figure } from "../lib/own";
import { nodeDb } from "./engine";
let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const of = <T,>(x: T[]) => x[int(0, x.length - 1)];

const shop = () => {
  const nc = int(2, 6), no = int(2, 12), ni = int(1, 20), np = int(1, 4), ns = int(1, 12);
  const pad = (n: number) => String(n).padStart(2, "0");
  const rows = (h: string, n: number, f: (i: number) => (string | number)[]) => h + "\n" + Array.from({ length: n }, (_, i) => f(i + 1).join(",")).join("\n");
  return [
    readCsv(rows("customer_id,name,region,balance", nc, (i) => [i, `C${i}`, of(["N", "S"]), int(0, 5) * 10]), "customers.csv"),
    readCsv(rows("order_id,customer_id,created_at,status,amount", no, (i) => [i, rnd() < 0.1 ? "" : int(1, nc), `2026-0${int(1, 2)}-${pad(int(1, 28))} ${pad(int(0, 23))}:00:00`, of(["paid", "open"]), int(1, 9) * 10]), "orders.csv"),
    readCsv(rows("item_id,order_id,product_id,qty,price", ni, (i) => [i, int(1, no), int(1, np), int(1, 3), int(1, 5) * 5]), "order_items.csv"),
    readCsv(rows("product_id,title,price,category", np, (i) => [i, `P${i}`, int(1, 5) * 5, of(["a", "b"])]), "products.csv"),
    readCsv(rows("shipment_id,order_id,carrier", ns, (i) => [i, int(1, no), of(["UPS", "DHL"])]), "shipments.csv"),
  ];
};

const RIGHT = [
  "SELECT c.region, SUM(o.amount) AS revenue FROM orders o JOIN customers c ON c.customer_id = o.customer_id GROUP BY c.region",
  "SELECT c.region, SUM(o.amount) AS revenue FROM customers c LEFT JOIN orders o ON c.customer_id = o.customer_id GROUP BY c.region",
  "SELECT c.name, COUNT(*) AS order_count FROM customers c JOIN orders o ON c.customer_id = o.customer_id GROUP BY c.name",
  "SELECT c.name, COUNT(o.order_id) AS orders FROM customers c LEFT JOIN orders o ON c.customer_id = o.customer_id GROUP BY c.name",
  "SELECT c.region, COUNT(*) AS n FROM customers c JOIN orders o ON c.customer_id = o.customer_id GROUP BY c.region",
  "SELECT p.category, SUM(i.qty * i.price) AS revenue FROM order_items i JOIN products p ON p.product_id = i.product_id JOIN orders o ON o.order_id = i.order_id WHERE o.status = 'paid' GROUP BY 1 ORDER BY 2 DESC",
  "SELECT c.name, SUM(i.qty * i.price) AS spent, COUNT(DISTINCT o.order_id) AS orders FROM customers c JOIN orders o USING (customer_id) JOIN order_items i USING (order_id) GROUP BY c.name",
  "SELECT SUM(i.qty * p.price) AS revenue FROM orders o JOIN order_items i USING (order_id) JOIN products p USING (product_id)",
  "SELECT c.name, SUM(p.price) AS total FROM customers c JOIN orders o ON o.customer_id=c.customer_id JOIN order_items i ON i.order_id=o.order_id JOIN products p ON p.product_id=i.product_id GROUP BY c.name",
  "WITH t AS (SELECT order_id, SUM(qty*price) AS item_total FROM order_items GROUP BY order_id) SELECT SUM(o.amount) AS amount, SUM(t.item_total) AS items FROM orders o LEFT JOIN t ON t.order_id = o.order_id",
  "WITH a AS (SELECT customer_id, SUM(amount) AS rev FROM orders GROUP BY 1), b AS (SELECT o.customer_id, COUNT(*) AS items FROM orders o JOIN order_items i ON i.order_id=o.order_id GROUP BY 1) SELECT c.name, a.rev, b.items FROM customers c LEFT JOIN a USING (customer_id) LEFT JOIN b USING (customer_id)",
  "SELECT c.region, SUM(o.amount) / COUNT(DISTINCT o.order_id) AS aov, AVG(o.amount) AS avg_order FROM orders o JOIN customers c ON c.customer_id=o.customer_id GROUP BY 1",
  "SELECT SUM(o.amount) AS r FROM orders o SEMI JOIN order_items i ON i.order_id = o.order_id",
  "SELECT SUM(amount) AS r FROM orders WHERE order_id IN (SELECT order_id FROM order_items WHERE product_id = 1)",
  "SELECT c.region, SUM(o.amount) * 100.0 / SUM(SUM(o.amount)) OVER () AS pct FROM orders o JOIN customers c USING (customer_id) GROUP BY c.region",
  "SELECT SUM(m) AS r FROM (SELECT o.order_id, MAX(o.amount) AS m FROM orders o JOIN order_items i ON i.order_id = o.order_id GROUP BY o.order_id)",
  "SELECT SUM(o.amount) AS r FROM orders o JOIN (SELECT order_id, MIN(item_id) AS item_id FROM order_items GROUP BY 1) i ON i.order_id=o.order_id",
  "WITH f AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY item_id) AS rn FROM order_items) SELECT SUM(o.amount) AS r FROM orders o JOIN f ON f.order_id = o.order_id AND f.rn = 1",
  "WITH d AS (SELECT DISTINCT o.order_id, o.amount, o.status FROM orders o JOIN shipments s USING (order_id)) SELECT status, SUM(amount) AS revenue FROM d GROUP BY status",
  "SELECT date_trunc('month', o.created_at) AS m, SUM(i.qty*i.price) AS revenue FROM orders o JOIN order_items i ON i.order_id=o.order_id GROUP BY ALL ORDER BY m",
  "SELECT COUNT(DISTINCT c.customer_id) AS customers, COUNT(o.order_id) AS orders, SUM(o.amount) AS amount FROM customers c JOIN orders o ON o.customer_id=c.customer_id",
  "SELECT COUNT(*) AS order_items FROM orders o JOIN order_items i ON i.order_id=o.order_id",
  "SELECT SUM(amount) AS r FROM orders WHERE created_at >= '2026-01-01' AND created_at < '2026-02-01'",
  "SELECT COUNT(*) AS n FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id)",
  "SELECT COUNT(*) AS n FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders WHERE customer_id IS NOT NULL)",
  "SELECT s.carrier, COUNT(DISTINCT o.order_id) AS orders FROM orders o JOIN shipments s USING (order_id) GROUP BY 1",
  "SELECT s.carrier, COUNT(*) AS shipments FROM orders o JOIN shipments s USING (order_id) GROUP BY 1",
  "SELECT SUM(CASE WHEN EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.order_id AND s.carrier = 'UPS') THEN o.amount ELSE 0 END) AS ups FROM orders o",
  "SELECT o.order_id, o.amount, SUM(o.amount) OVER () AS total FROM orders o JOIN customers c USING (customer_id)",
  "SELECT o.order_id, (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.order_id) AS items, o.amount FROM orders o",
  "SELECT p.title, SUM(i.qty) AS units FROM products p LEFT JOIN order_items i USING (product_id) GROUP BY 1 ORDER BY 2 DESC LIMIT 2",
  "SELECT c.name, AVG(o.amount) AS avg_order FROM customers c JOIN orders o USING (customer_id) WHERE o.order_id IN (SELECT order_id FROM shipments) GROUP BY 1 HAVING COUNT(*) > 1",
];

// A wrong query, and the query that gives the true answer.
const WRONG: [string, string][] = [
  ["SELECT SUM(c.balance) AS owed FROM customers c JOIN orders o USING (customer_id)", "SELECT SUM(balance) FROM customers WHERE customer_id IN (SELECT customer_id FROM orders)"],
  ["SELECT SUM(o.amount) AS revenue FROM orders o JOIN order_items i USING (order_id)", "SELECT SUM(amount) FROM orders WHERE order_id IN (SELECT order_id FROM order_items)"],
  ["SELECT SUM(o.amount) AS revenue FROM orders o LEFT JOIN shipments s USING (order_id) WHERE o.status = 'paid'", "SELECT SUM(amount) FROM orders WHERE status = 'paid'"],
  ["SELECT SUM(o.amount) AS revenue FROM orders o JOIN shipments s USING (order_id) WHERE s.carrier = 'UPS'", "SELECT SUM(amount) FROM orders WHERE order_id IN (SELECT order_id FROM shipments WHERE carrier = 'UPS')"],
  ["SELECT SUM(i.qty * i.price) AS revenue FROM orders o JOIN order_items i USING (order_id) JOIN shipments s USING (order_id)", "SELECT SUM(qty * price) FROM order_items WHERE order_id IN (SELECT order_id FROM shipments)"],
  ["SELECT COUNT(*) AS orders FROM orders o JOIN order_items i USING (order_id)", "SELECT COUNT(DISTINCT order_id) FROM order_items"],
  ["SELECT SUM(CASE WHEN s.carrier = 'UPS' THEN o.amount ELSE 0 END) AS ups FROM orders o JOIN shipments s USING (order_id)", "SELECT COALESCE(SUM(amount), 0) FROM orders WHERE order_id IN (SELECT order_id FROM shipments WHERE carrier = 'UPS')"],
  ["WITH j AS (SELECT o.order_id, o.amount, s.carrier FROM orders o JOIN shipments s USING (order_id)) SELECT SUM(amount) AS revenue FROM j", "SELECT SUM(amount) FROM orders WHERE order_id IN (SELECT order_id FROM shipments)"],
  ["SELECT COUNT(*) AS n FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders)", "SELECT COUNT(*) FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id)"],
];

test("no alarm on a correct query, and none of the wrong answers gets through", async () => {
  const db = await nodeDb();
  const falseAlarms: string[] = [], missed: string[] = [], onceWrong: string[] = [];
  let right = 0, off = 0;
  for (let k = 0; k < 60; k++) {
    const tables = shop();
    await loadOwn(db, tables);
    for (const q of RIGHT) {
      const h = headline(await checkOwn(db.run, q, tables));
      right++;
      if (h.state === "broken") falseAlarms.push(`${k}: ${q}: ${h.text}`);
      expect(h.text).not.toContain("could not follow");
    }
    for (const [q, truth] of WRONG) {
      const r = await checkOwn(db.run, q, tables), h = headline(r);
      const said = r.answer.rows[0][0], should = (await checkOwn(db.run, truth, tables)).answer.rows[0][0];
      if (Number(said) === Number(should)) { if (h.state === "broken") falseAlarms.push(`${k}: ${q}: ${h.text}`); continue; }
      off++;
      if (h.state !== "broken") missed.push(`${k}: ${q}: said ${said}, true ${should}, ${h.text}`);
      if (h.finding?.once !== undefined && h.finding.once !== figure(should)) onceWrong.push(`${k}: ${q}: ${h.finding.once}, true ${should}`);
    }
  }
  expect(falseAlarms).toEqual([]);
  expect(missed).toEqual([]);
  expect(onceWrong).toEqual([]);
  expect([right, off]).toEqual([1920, 324]);
}, 110000);
