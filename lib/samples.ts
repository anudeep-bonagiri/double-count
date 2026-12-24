import type { CheckName, Table } from "./checks";

// Three sample queries with saved starting rows, so the page works without the model.
// The rows are made up for the samples. Each fix is hand-written and is still
// rerun on the breaking table before the page shows it.
// `lines` and `fixLines` are the query and the fix with the aggregate removed: they list
// what was added, as key, detail, amount. The page checks that they foot to the real answer.
export type Sample = {
  id: CheckName;
  label: string;
  link: string; // the sample's name in the row of links
  action: string; // what the first tap does, as the button says it
  fixLabel: string; // what the knife switch does, as its plate says it
  refuse: string; // said when a carton the check cannot cut is tapped
  what: string; // heading of the description column
  money: boolean; // print figures with two decimals
  query: string;
  fix: string;
  lines: string;
  fixLines: string;
  tables: Table[];
};

export const samples: Sample[] = [
  {
    id: "fan-out",
    label: "Shipped revenue",
    link: "second shipment",
    action: "Split order 7 into two shipments",
    fixLabel: "count orders, not boxes",
    refuse: "only order 7 can be cut in this build",
    what: "what SUM added",
    money: true,
    lines: "SELECT 'order ' || o.id AS key, 'shipment ' || s.id AS detail, o.amount AS amount\nFROM orders o\nJOIN shipments s ON s.order_id = o.id\nORDER BY s.id",
    fixLines: "SELECT 'order ' || o.id AS key, NULL AS detail, o.amount AS amount\nFROM orders o\nWHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)\nORDER BY o.id",
    query: "SELECT SUM(o.amount) AS revenue\nFROM orders o\nJOIN shipments s ON s.order_id = o.id",
    fix: "SELECT SUM(o.amount) AS revenue\nFROM orders o\nWHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)",
    tables: [
      {
        name: "orders",
        columns: [{ name: "id", type: "INTEGER" }, { name: "customer", type: "VARCHAR" }, { name: "amount", type: "INTEGER" }],
        rows: [[7, "Ada", 100], [8, "Bo", 200]],
      },
      {
        name: "shipments",
        columns: [{ name: "id", type: "INTEGER" }, { name: "order_id", type: "INTEGER" }, { name: "carrier", type: "VARCHAR" }],
        rows: [[1, 7, "UPS"], [2, 8, "DHL"]],
      },
    ],
  },
  {
    id: "not-in-null",
    label: "Customers with no order",
    link: "blank label",
    action: "Add one order with no customer",
    fixLabel: "match each customer, skip the blank",
    refuse: "",
    what: "what COUNT counted",
    money: false,
    lines: "SELECT 'customer ' || id AS key, name AS detail, 1 AS amount\nFROM customers\nWHERE id NOT IN (SELECT customer_id FROM orders)\nORDER BY id",
    fixLines: "SELECT 'customer ' || c.id AS key, c.name AS detail, 1 AS amount\nFROM customers c\nWHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)\nORDER BY c.id",
    query: "SELECT COUNT(*) AS customers_without_orders\nFROM customers\nWHERE id NOT IN (SELECT customer_id FROM orders)",
    fix: "SELECT COUNT(*) AS customers_without_orders\nFROM customers c\nWHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)",
    tables: [
      {
        name: "customers",
        columns: [{ name: "id", type: "INTEGER" }, { name: "name", type: "VARCHAR" }],
        rows: [[1, "Ada"], [2, "Bo"], [3, "Cy"]],
      },
      {
        name: "orders",
        columns: [{ name: "id", type: "INTEGER" }, { name: "customer_id", type: "INTEGER" }, { name: "amount", type: "INTEGER" }],
        rows: [[7, 1, 100], [8, 2, 200]],
      },
    ],
  },
  {
    id: "between-end",
    label: "November revenue",
    link: "midnight",
    action: "Add one order at midnight",
    fixLabel: "stop before midnight",
    refuse: "",
    what: "what SUM added",
    money: true,
    lines: "SELECT 'order ' || id AS key, strftime(created_at, '%m-%d %H:%M') AS detail, amount AS amount\nFROM orders\nWHERE created_at BETWEEN '2026-11-01' AND '2026-12-01'\nORDER BY created_at",
    fixLines: "SELECT 'order ' || id AS key, strftime(created_at, '%m-%d %H:%M') AS detail, amount AS amount\nFROM orders\nWHERE created_at >= '2026-11-01' AND created_at < '2026-12-01'\nORDER BY created_at",
    query: "SELECT SUM(amount) AS november_revenue\nFROM orders\nWHERE created_at BETWEEN '2026-11-01' AND '2026-12-01'",
    fix: "SELECT SUM(amount) AS november_revenue\nFROM orders\nWHERE created_at >= '2026-11-01' AND created_at < '2026-12-01'",
    tables: [
      {
        name: "orders",
        columns: [{ name: "id", type: "INTEGER" }, { name: "created_at", type: "TIMESTAMP" }, { name: "amount", type: "INTEGER" }],
        rows: [[7, "2026-11-03 09:15:00", 100], [8, "2026-11-28 17:40:00", 200]],
      },
    ],
  },
];
