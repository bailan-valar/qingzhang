"""SQLite bookkeeping. Call mutations inside a single explicit transaction."""
from datetime import date
from decimal import Decimal
import json
from pathlib import Path
import re
import sqlite3

from accounting import (CATEGORIES, COMPANY, EMPTY, TODAY, TYPES, account_name, calculate, fmt,
                        missing_details, money, normalize, possible_duplicates, require, row_fields)
from sources import ALL, MANUAL, canonical


def cents(value):
    return int(money(value) * 100)


def yuan(n):
    return Decimal(n) / 100


def month_key(value):
    require(isinstance(value, str) and date.fromisoformat(value+"-01").isoformat()[:7] == value,
            "月份需为 YYYY-MM")
    return value


def clean(value):
    require(isinstance(value, str) and value.strip() not in ("", EMPTY) and
            not re.search(r"[\r\n|<>]|\!\[", value), "名称需为纯文本")
    return value.strip()


def upgrade_transactions(db):
    """Upgrade on the first posting, under its transaction and pre-write backup.

    V1 has a fixed kind CHECK. Retain rowids, all original links, voids and nulls.
    Read-only queries and sync never need to migrate the book or the import catalog.
    """
    version = db.execute("PRAGMA main.user_version").fetchone()[0]
    if version == 2:
        return
    require(version == 1 and db.in_transaction, "账本结构升级需要在写入事务内完成")
    schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
    ddl = schema.partition("-- Transaction schema (also used for upgrades)\n")[2].partition("COMMIT;")[0]
    # executescript commits any open transaction, so run each DDL statement separately.
    statements, current = [], ""
    for line in ddl.splitlines(keepends=True):
        current += line
        if sqlite3.complete_statement(current):
            statements.append(current.strip())
            current = ""
    require(statements and not current.strip() and statements[0].startswith("CREATE TABLE transactions ")
            and statements[-1] == "PRAGMA main.user_version=2;", "账本升级脚本不完整")
    columns = ("id,day,clock,kind,amount_cents,category,sub,account,to_account,project,merchant,"
               "nature,note,exclude_budget,original_id,source,trade_no,batch_id,voided")
    require([r[1] for r in db.execute("PRAGMA main.table_info(transactions)")] == columns.split(","),
            "原账本字段与预期不一致，未升级")
    db.execute("DROP VIEW main.net_flows")
    db.execute("DROP VIEW main.account_movements")
    db.execute("ALTER TABLE main.transactions RENAME TO transactions_v1")
    db.execute(statements[0])
    db.execute(f"INSERT INTO main.transactions(rowid,{columns}) SELECT rowid,{columns} FROM main.transactions_v1")
    db.execute("DROP TABLE main.transactions_v1")
    for statement in statements[1:]:
        db.execute(statement)


def decode(record):
    r = record
    values = {"id": r["id"], "日期": r["day"], "时间": r["clock"], "类型": r["kind"],
              "金额": fmt(yuan(r["amount_cents"])), "一级分类": r["category"], "二级分类": r["sub"],
              "账户": r["account"], "转出账户": r["account"], "转入账户": r["to_account"],
              "项目": r["project"], "备注": r["note"], "不计预算": "是" if r["exclude_budget"] else "否",
              "原单": r["original_id"], "商户": r["merchant"], "性质": r["nature"],
              "来源": canonical(r["source"]), "订单号": r["trade_no"],
              "支出用途": r["purpose"] if "purpose" in r.keys() else None}
    keys = row_fields(r["kind"]) + ["类型"]
    return {k: values[k] or EMPTY for k in keys}


def encode(row):
    def get(k):
        return None if row.get(k, EMPTY) == EMPTY else row[k]
    return dict(id=row["id"], day=row["日期"], clock=get("时间"), kind=row["类型"],
                amount_cents=cents(row["金额"]), category=get("一级分类"), sub=row.get("二级分类"),
                purpose=get("支出用途"),
                account=get("账户") or get("转出账户"), to_account=get("转入账户"), project=get("项目"),
                merchant=get("商户"), nature=get("性质"), note=get("备注"),
                exclude_budget=int(row.get("不计预算") == "是"), original_id=get("原单"),
                source=get("来源") or MANUAL, trade_no=get("订单号"))


def audit(db, action, target, old, new, reason):
    def dump(data):
        return json.dumps(data, ensure_ascii=False, default=str) if data is not None else None
    db.execute("INSERT INTO change_logs(action,target,before_json,after_json,reason) VALUES(?,?,?,?,?)",
               (action, target, dump(old), dump(new), reason))


def settings(db, op, patch, reason):
    if op == "预算":
        key = month_key(patch["月份"])
        require(set(patch) == {"月份","金额"}, "预算只需月份和金额")
        old = db.execute("SELECT * FROM budgets WHERE month=?", (key,)).fetchone()
        if str(patch["金额"]) in ("0","0.00"):
            db.execute("DELETE FROM budgets WHERE month=?", (key,))
        else:
            db.execute("""INSERT INTO budgets VALUES(?,?) ON CONFLICT(month)
                          DO UPDATE SET amount_cents=excluded.amount_cents""", (key, cents(patch["金额"])))
    elif op == "余额":
        require(set(patch) == {"账户","基准日","余额"}, "需提供账户、基准日和当日结束时的余额")
        require(not missing_details(patch), "基准余额需要实际账户名称，勿填支付平台或完整卡号")
        key, day, value = account_name(clean(patch["账户"])), patch["基准日"], str(patch["余额"])
        patch["账户"] = key
        require(date.fromisoformat(day).isoformat() == day <= TODAY, "请检查基准日")
        require(re.fullmatch(r"-?[0-9]+(?:\.[0-9]{1,2})?", value), "余额精确到分")
        old = db.execute("SELECT * FROM accounts WHERE name=?", (key,)).fetchone()
        db.execute("""INSERT INTO accounts VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET
                   anchor_date=excluded.anchor_date,anchor_cents=excluded.anchor_cents""",
                   (key, day, int(Decimal(value)*100)))
    else:
        require(set(patch) <= {"商户","一级分类","二级分类"}, "请指定商户与支出分类")
        key, cat, sub = clean(patch["商户"]), patch["一级分类"], clean(patch["二级分类"]) if "二级分类" in patch else EMPTY
        require(cat in CATEGORIES, "请检查支出分类")
        old = db.execute("SELECT * FROM rules WHERE merchant=?", (key,)).fetchone()
        db.execute("INSERT OR IGNORE INTO merchants VALUES(?)", (key,))
        db.execute("INSERT OR IGNORE INTO categories VALUES('支出',?,?)", (cat, sub))
        db.execute("""INSERT INTO rules(merchant,category,sub) VALUES(?,?,?) ON CONFLICT(merchant)
                      DO UPDATE SET category=excluded.category,sub=excluded.sub""", (key, cat, sub))
    audit(db, op, key, dict(old) if old else None, patch, reason)
    return {"操作": op, **patch}


def post(db, batch, import_id=None, *, reviewed_batch=None):
    require(isinstance(batch, list) and batch, "请提供非空 JSON 数组")
    if import_id is not None:
        import_id = clean(import_id)
        db.execute("INSERT INTO import_batches(id,item_count) VALUES(?,?)", (import_id, len(batch)))
    origin = MANUAL
    if reviewed_batch:
        imported = db.execute("SELECT source FROM imports.batches WHERE id=?", (reviewed_batch,)).fetchone()
        require(imported, "无法核对导入来源")
        origin = canonical(imported[0])
    changes, sequence = [], {}
    for item in batch:
        require(isinstance(item, dict), "批次每项应为对象")
        patch = item.copy()
        op = patch.pop("操作", "新增")
        reason = patch.pop("原因", None)
        require(not (import_id or reviewed_batch) or op == "新增", "导入批次只接受新增")
        if op in ("预算","余额","分类规则"):
            changes.append(settings(db, op, patch, reason))
            continue
        confirmed = patch.pop("确认另笔", False)
        old = None
        if op == "新增":
            require("id" not in patch and "日期" in patch, "新增需给日期，编号自动生成")
            prefix = date.fromisoformat(patch["日期"]).strftime("b%Y%m-")
            if prefix not in sequence:
                sequence[prefix] = db.execute("""SELECT COALESCE(MAX(CAST(substr(id,9) AS INTEGER)),0)
                                                FROM transactions WHERE id GLOB ?""", (prefix+"*",)).fetchone()[0]
            sequence[prefix] += 1
            key = prefix + f"{sequence[prefix]:03d}"
            # Only the reviewed import path can assign an import source.
            if reviewed_batch:
                require(canonical(patch.get("来源")) == origin, "流水与导入批次来源不符")
            elif patch.get("来源") in ALL and patch["来源"] != MANUAL:
                raise ValueError("请通过导入记录库审核入账，不能手填导入来源")
            row = {"id": key, **patch, "来源": origin}
            if row.get("类型") == "支出" and row.get("商户") and not row.get("一级分类"):
                rule = db.execute("SELECT category,sub FROM rules WHERE merchant=?", (row["商户"],)).fetchone()
                if rule:
                    row["一级分类"] = rule["category"]
                    row.setdefault("二级分类", rule["sub"])
        else:
            key = patch["id"]
            before = db.execute("SELECT * FROM transactions WHERE id=? AND voided=0", (key,)).fetchone()
            require(before and op in ("更正","撤销"), "操作无效或找不到有效原单")
            old = decode(before)
            require(canonical(patch.get("来源",old["来源"])) == old["来源"], "更正不能改写账单来源")
            patch.pop("来源",None)
            if old["来源"] != MANUAL:
                require(patch.get("订单号",old["订单号"]) == old["订单号"], "不能改写导入单号")
            if op == "撤销":
                require(set(patch) == {"id"}, "撤销只指定编号")
                db.execute("UPDATE transactions SET voided=1 WHERE id=?", (key,))
                audit(db, op, key, old, None, reason)
                changes.append({"撤销": key})
                continue
            if "类型" in patch and patch["类型"] != old["类型"]:
                require(patch["类型"] in TYPES, "请明确更正后的交易类型")
                allowed = row_fields(patch["类型"])
                row = {**{k:v for k,v in old.items() if k in allowed}, **patch}
            else:
                row = {**old, **patch}
            if old.get("支出用途") == COMPANY and row.get("支出用途") != COMPANY and "不计预算" not in patch:
                row.pop("不计预算", None)  # The exemption was automatic for the company advance.
        normalize(row)
        data = encode(row)
        upgrade_transactions(db)
        if not reviewed_batch and data["trade_no"] and any(
                r[1]=="imports" for r in db.execute("PRAGMA database_list")):
            pending = db.execute("SELECT id FROM imports.review_items WHERE source=? AND trade_no=? AND status!='已入账'",
                                 (data["source"],data["trade_no"])).fetchone()
            require(not pending, "该订单已进入审核清单，请按编号处理")
        if confirmed is not True:
            similar = db.execute("""SELECT * FROM transactions WHERE voided=0 AND amount_cents=:amount_cents
                                    AND day BETWEEN date(:day,'-1 day') AND date(:day,'+1 day')""", data)
            conflicts = list(possible_duplicates(row, {r["id"]: decode(r) for r in similar}))
            require(not conflicts, f"{row['日期']} {row['备注']} {row['金额']} 可能与 {conflicts} 重复，未写入")
        for name in (data["account"], data["to_account"]):
            if name:
                db.execute("INSERT OR IGNORE INTO accounts(name) VALUES(?)", (name,))
        if data["project"]:
            db.execute("INSERT OR IGNORE INTO projects VALUES(?)", (data["project"],))
        if data["merchant"]:
            db.execute("INSERT OR IGNORE INTO merchants VALUES(?)", (data["merchant"],))
        if data["category"]:
            db.execute("INSERT OR IGNORE INTO categories VALUES(:kind,:category,:sub)", data)
        # Column names are fixed in encode(), never taken from the supplied JSON.
        if old is None:
            data["batch_id"] = reviewed_batch or import_id
            columns = ",".join(data)
            params = ",".join(":"+k for k in data)
            db.execute(f"INSERT INTO transactions({columns}) VALUES({params})", data)
        else:
            assignments = ",".join(f"{k}=:{k}" for k in data if k != "id")
            db.execute(f"UPDATE transactions SET {assignments} WHERE id=:id", data)
        audit(db, op, key, old, row, reason)
        changes.append(row)
    return changes


def snapshot(db):
    records = db.execute("SELECT * FROM transactions WHERE voided=0 ORDER BY day, rowid")
    rows = {r["id"]: decode(r) for r in records}
    months = calculate(rows)
    totals = db.execute("""SELECT substr(day,1,7),SUM(CASE WHEN kind='收入' THEN net_cents ELSE 0 END),
                        SUM(CASE WHEN kind='支出' THEN net_cents ELSE 0 END),SUM(net_cents>0)
                        FROM net_flows GROUP BY 1""")
    for month, income, expense, count in totals:
        m = months[month]
        require((yuan(income),yuan(expense),count) == (m["收入"],m["净支出"],m["收支笔数"]),
                f"{month} 汇总复核失败")
    sql_changes = {(m, name or EMPTY): yuan(n) for m, name, n in db.execute(
        "SELECT substr(day,1,7), account, SUM(cents) FROM account_movements GROUP BY 1,2")}
    require(sql_changes == {(m, name): n for m, values in months.items()
                            for name, n in values["账户变动"].items()}, "逐月账户变动复核失败")
    budgets = {m: yuan(n) for m,n in db.execute("SELECT * FROM budgets")}
    balances = {}
    for name, day, n in db.execute("SELECT * FROM accounts WHERE anchor_date IS NOT NULL"):
        change = db.execute("SELECT COALESCE(SUM(cents),0) FROM account_movements WHERE account=? AND day>?",
                            (name,day)).fetchone()[0]
        balances[name] = (day, yuan(n), yuan(n+change))
    return rows, months, budgets, balances
