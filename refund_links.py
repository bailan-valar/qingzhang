"""Link refund review IDs before expense ledger IDs exist. No automatic posting."""
from tools import _bootstrap  # noqa: F401
from collections import Counter
import json
import re

from accounting import require
from alipay_reader import ACCOUNTS
from sources import ALIPAY, card_from_export
from storage import cents
import party_drafts


def links(db):
    if not db.execute("SELECT 1 FROM imports.sqlite_master WHERE type='table' AND name='refund_links'").fetchone():
        return {}
    return dict(db.execute("SELECT refund_id, expense_id FROM imports.refund_links ORDER BY refund_id"))


def _expenses(db, ids):
    """Only live expense lines can receive refunds, including after a split or void."""
    return [key for key in ids if db.execute(
        "SELECT 1 FROM transactions WHERE id=? AND kind='支出' AND voided=0", (key,)).fetchone()]


def link(db, batch, pairs):
    require(isinstance(pairs, list) and pairs and batch, "请提供退款批次和对应的审核编号")
    existing = links(db)
    drafts = party_drafts.load(db)
    wanted, added = {}, []
    totals = Counter()
    for refund, expense in existing.items():
        row = db.execute("SELECT amount_cents,status FROM imports.review_items WHERE id=?", (refund,)).fetchone()
        if row["status"] != "已排除":
            totals[expense] += row["amount_cents"]
    for pair in pairs:
        require(isinstance(pair, dict) and set(pair) == {"退款编号", "原单编号"}
                and all(type(k) is int and k > 0 for k in pair.values()), "请指定退款和原支出的审核编号")
        key, parent = pair["退款编号"], pair["原单编号"]
        require(key not in wanted and key != parent, "退款编号重复或与原单相同")
        wanted[key] = parent
        refund, expense = [db.execute("SELECT * FROM imports.review_items WHERE id=?", (n,)).fetchone()
                           for n in (key, parent)]
        require(refund and expense and refund["batch_id"] == batch
                and refund["source"] == expense["source"] == ALIPAY, f"请核对第 {key} 笔的批次、来源和编号")
        if key in existing:
            require(existing[key] == parent, f"第 {key} 笔已关联其他原单")
            continue
        credit, purchase = (json.loads(r["raw_json"]) for r in (refund, expense))
        require(refund["status"] == "待审核" and credit.get("交易状态") == "退款成功"
                and refund["direction"] == credit.get("收/支") in ("不计收支", "收入")
                and not drafts.get(key, (0, None))[1], f"第 {key} 笔不是可关联的待审退款")
        expense_draft = drafts.get(parent, (0, None))[1]
        require(expense["status"] == "待审核" and expense["direction"] == purchase.get("收/支") == "支出"
                and purchase.get("交易状态") in ("交易成功", "支付成功")
                and (not expense_draft or expense_draft.get("性质") == "支出"),
                f"第 {parent} 笔不是成功的待审支出")
        # Match the full payment order before the refund suffix, not a loose prefix.
        order = expense["trade_no"]
        require(re.fullmatch(r"[0-9]+", order) and refund["trade_no"].startswith((order+"_", order+"*"))
                and len(refund["trade_no"]) > len(order)+1 and refund["occurred"] >= expense["occurred"],
                f"第 {key} 笔退款与第 {parent} 笔支出单号或时间不符")
        totals[parent] += refund["amount_cents"]
        require(totals[parent] <= expense["amount_cents"], f"累计退款超过第 {parent} 笔支出")
        added.append((key, parent))
    if added:
        db.execute("""CREATE TABLE IF NOT EXISTS imports.refund_links(
            refund_id INTEGER PRIMARY KEY REFERENCES review_items(id),
            expense_id INTEGER NOT NULL REFERENCES review_items(id) CHECK(expense_id!=refund_id),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) STRICT""")
        db.executemany("INSERT INTO imports.refund_links(refund_id,expense_id) VALUES(?,?)", added)
        db.executemany("INSERT INTO imports.history(item_id,action,details) VALUES(?,'关联退款',?)",
                       [(key, json.dumps({"原单编号":parent}, ensure_ascii=False)) for key,parent in added])
    return {"新增关联":len(added), "已有关联":len(wanted)-len(added), "对应原单":len(set(wanted.values()))}


def annotate(db, items):
    """Build both directions across batches without modifying either original row."""
    pairs = links(db)
    if not pairs:
        return
    lookup = {r["编号"]: r for r in items}
    def brief(item):
        return {k:item[k] for k in ("编号","批次","日期","金额","状态")}
    for key, parent in pairs.items():
        credit, purchase = lookup[key], lookup[parent]
        credit["关联原单"] = {**brief(purchase), "已记编号":_expenses(db, purchase["已记编号"])}
        purchase.setdefault("关联退款", []).append(brief(credit))
        if credit["状态"] != "待审核":
            continue
        raw = db.execute("SELECT raw_json FROM imports.review_items WHERE id=?", (key,)).fetchone()[0]
        payment = json.loads(raw).get("收/付款方式", "")
        account = ACCOUNTS.get(payment) or card_from_export(payment)
        credit["草稿"] = {"性质":"退款", "原单审核编号":parent,
                         "说明":f"按交易单号关联原支出（审核编号 {parent}），冲减原单。"}
        if account:
            credit["草稿"]["账户"] = account


def check_review(db, pairs, key, lines):
    """Resolve the review ID at approval time. Never use it as a transaction ID."""
    if key in pairs and lines is not None:
        parent = pairs[key]
        row = db.execute("SELECT posted_ids FROM imports.review_items WHERE id=? AND status='已入账'",
                         (parent,)).fetchone()
        ids = _expenses(db, json.loads(row[0])) if row else []
        require(ids, f"请先审核并入账原支出（审核编号 {parent}）")
        for line in lines:
            require(line.get("类型") == "退款", f"第 {key} 笔已关联原支出，只能按退款审核")
            if len(ids) == 1 and not line.get("原单"):
                line["原单"] = ids[0]
            require(line.get("原单") in ids, f"请核对第 {parent} 笔支出对应的账本编号")
    if key in pairs.values():
        total = db.execute("""SELECT COALESCE(SUM(r.amount_cents),0) FROM imports.refund_links l
                            JOIN imports.review_items r ON r.id=l.refund_id
                            WHERE l.expense_id=? AND r.status!='已排除'""", (key,)).fetchone()[0]
        require(sum(cents(v["金额"]) for v in (lines or []) if v.get("类型")=="支出") >= total,
                f"第 {key} 笔有关联退款，请保留足额的原支出或先核对退款")
