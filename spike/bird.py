"""Scoreboard kill check.

Takes predicted SQLite queries from the BIRD Mini-Dev repo, translates each to
DuckDB with sqlglot, and runs it in DuckDB against that question's schema.
The tables are empty: this proves a query parses, binds and executes in DuckDB.
It does not prove the answer matches SQLite on real rows.

Usage: python -I spike/bird.py <mini_dev repo path> [count] [model file]
"""
import json
import re
import sys
from collections import Counter

import duckdb
import sqlglot

repo = sys.argv[1]
count = int(sys.argv[2]) if len(sys.argv) > 2 else 20
pred_file = sys.argv[3] if len(sys.argv) > 3 else "predict_mini_dev_gpt-4-turbo_sqlite.json"

preds = json.load(open(f"{repo}/llm/exp_result/sql_output_kg/{pred_file}"))
schemas = {}
for line in open(f"{repo}/finetuning/inference/mini_dev_prompt.jsonl"):
    row = json.loads(line)
    schemas.setdefault(row["db_id"], row["schema"])


def make_db(schema_sql):
    """Empty DuckDB tables from the SQLite schema. Key constraints are dropped."""
    con = duckdb.connect()
    text = re.sub(r"--[^\n]*", "", schema_sql)
    for stmt in sqlglot.parse(text, read="sqlite"):
        if stmt is None:
            continue
        for node in list(stmt.find_all(sqlglot.exp.ForeignKey, sqlglot.exp.PrimaryKey,
                                       sqlglot.exp.Constraint, sqlglot.exp.ColumnConstraint)):
            node.pop()
        con.execute(stmt.sql(dialect="duckdb"))
    return con


def try_run(con, sql):
    try:
        con.execute(sql).fetchall()
        return None
    except Exception as err:  # noqa: BLE001
        return str(err).split("\n")[0][:110]


ids = sorted(preds, key=int)[:count]
as_is = translated = 0
fails = []
for qid in ids:
    sql, _, db_id = preds[qid].partition("\t----- bird -----\t")
    con = make_db(schemas[db_id])
    if try_run(con, sql) is None:
        as_is += 1
    try:
        duck_sql = sqlglot.transpile(sql, read="sqlite", write="duckdb")[0]
        err = try_run(con, duck_sql)
    except Exception as e:  # noqa: BLE001
        err = "sqlglot: " + str(e).split("\n")[0][:100]
    if err is None:
        translated += 1
    else:
        fails.append((qid, db_id, err))

n = len(ids)
print(f"source: {pred_file} (first {n} questions by id)")
print(f"sqlglot {sqlglot.__version__}, duckdb {duckdb.__version__}")
print(f"run in DuckDB as written:           {as_is} of {n}")
print(f"run in DuckDB after sqlglot:        {translated} of {n}")
print(f"failed to translate or run:         {len(fails)} of {n}")
kinds = Counter(re.sub(r"[\"'`].*", "", e)[:60] for _, _, e in fails)
for kind, c in kinds.most_common(8):
    print(f"  {c:3d}  {kind}")
for qid, db_id, e in fails[:5]:
    print(f"  example q{qid} ({db_id}): {e}")
ok = translated * 2 >= n
print("PASS: at least half run in DuckDB" if ok else "FAIL: fewer than half run in DuckDB")
sys.exit(0 if ok else 1)
