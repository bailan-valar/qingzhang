"""File imports remain separate from posted transactions until a review decision."""
from tools import _bootstrap  # noqa: F401
from collections import Counter
import json
import re

from accounting import PURPOSES, TODAY, account_fields, fmt, missing_details, require
from reports import _safe, _table
from storage import cents, post, yuan
from sources import ALIPAY, IMPORTS, WECHAT, canonical
import party_drafts
import refund_links


def attached(db):
    return any(r[1] == "imports" for r in db.execute("PRAGMA database_list"))


def available(db):
    return attached(db) and db.execute(
        "SELECT 1 FROM imports.sqlite_master WHERE type='table' AND name='review_items'").fetchone()


def dump(value):
    return json.dumps(value, ensure_ascii=False, default=str)


def _create_items(db, name):
    require(name in {"review_items", "review_items_v2"}, "导入表名称错误")
    db.execute(f"""CREATE TABLE IF NOT EXISTS imports.{name}(
        id INTEGER PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id),
        source TEXT NOT NULL, trade_no TEXT NOT NULL, source_row INTEGER NOT NULL,
        occurred TEXT NOT NULL, direction TEXT NOT NULL, amount_cents INTEGER NOT NULL,
        summary TEXT NOT NULL, raw_json TEXT NOT NULL, issues_json TEXT NOT NULL,
        proposal_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT '待审核'
            CHECK(status IN ('待审核','已入账','已排除')),
        decision TEXT, posted_ids TEXT, reviewed_at TEXT,
        CHECK(amount_cents>0 OR (amount_cents=0 AND source='{ALIPAY}' AND status!='已入账')),
        UNIQUE(source,trade_no), UNIQUE(batch_id,source_row)
    ) STRICT""")


def begin_zero_import(db, *, preview):
    """Upgrade a v1 import catalog within the same transaction as its first zero row."""
    require(not db.in_transaction, "零元导入须在独立事务开始时处理")
    version = db.execute("PRAGMA imports.user_version").fetchone()[0]
    require(version in (1, 2), "导入库版本不符")
    # SQLite table rebuild: keep the child tables and their references to the
    # original name. The caller checks all foreign keys before committing.
    if version == 1:
        db.execute("PRAGMA foreign_keys=OFF")
    db.execute("BEGIN" if preview else "BEGIN IMMEDIATE")
    if db.execute("PRAGMA imports.user_version").fetchone()[0] == 2:
        return
    require(not db.execute("""SELECT 1 FROM imports.sqlite_master
        WHERE name='review_items_v2' OR (tbl_name='review_items'
        AND type IN ('index','trigger') AND sql IS NOT NULL)""").fetchone(),
        "导入表有额外结构，请先检查")
    _create_items(db, "review_items_v2")
    db.execute("INSERT INTO imports.review_items_v2 SELECT * FROM imports.review_items")
    db.execute("DROP TABLE imports.review_items")
    db.execute("ALTER TABLE imports.review_items_v2 RENAME TO review_items")
    db.execute("PRAGMA imports.user_version=2")


def initialize(db):
    if not attached(db):
        require(not db.execute("PRAGMA database_list").fetchone()[2], "缺少独立导入记录库")
        db.execute("ATTACH DATABASE ':memory:' AS imports")
    db.execute("""CREATE TABLE IF NOT EXISTS imports.batches(
        id TEXT PRIMARY KEY, source TEXT NOT NULL, fingerprint TEXT NOT NULL, filename TEXT NOT NULL,
        sheet TEXT NOT NULL, first_row INTEGER NOT NULL, last_row INTEGER NOT NULL,
        total INTEGER NOT NULL, added INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT""")
    new = not available(db)
    _create_items(db, "review_items")
    db.execute("""CREATE TABLE IF NOT EXISTS imports.batch_rows(
        batch_id TEXT REFERENCES batches(id), row_no INTEGER, item_id INTEGER REFERENCES review_items(id),
        repeated INTEGER NOT NULL, PRIMARY KEY(batch_id,row_no)
    ) STRICT""")
    db.execute("""CREATE TABLE IF NOT EXISTS imports.history(
        id INTEGER PRIMARY KEY, item_id INTEGER REFERENCES review_items(id), action TEXT NOT NULL,
        details TEXT, timestamp_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT""")
    if new:
        db.execute("PRAGMA imports.user_version=2")


def batches(db):
    if not available(db):
        return []
    links = {}
    for b,i in db.execute("SELECT batch_id,item_id FROM imports.batch_rows ORDER BY batch_id,row_no"):
        if i is not None:
            links.setdefault(b,[]).append(i)
    return [{"编号":r["id"],"来源":canonical(r["source"]),"文件名":r["filename"],"工作表":r["sheet"],
             "首行":r["first_row"],"末行":r["last_row"],"读取":r["total"],"新增":r["added"],
             "重复":r["total"]-r["added"],"指纹":r["fingerprint"],"导入时间":r["local_time"],
             "范围编号":links.get(r["id"],[])}
            for r in db.execute("""SELECT *,datetime(created_at,'+8 hours') AS local_time
                                   FROM imports.batches ORDER BY rowid DESC""")]


def stage(db, fingerprint, entries, filename="微信支付账单", sheet="Sheet1", source=WECHAT):
    require(re.fullmatch("[0-9a-fA-F]{64}", fingerprint) and entries, "请检查原始文件或范围")
    if not available(db):
        initialize(db)
    require(source in IMPORTS, "未识别的导入来源")
    prefix = IMPORTS[source]
    seq = db.execute("SELECT COALESCE(MAX(CAST(substr(id,?) AS INTEGER)),0)+1 FROM imports.batches WHERE id GLOB ?",
                     (len(prefix)+2,prefix+"-*")).fetchone()[0]
    batch = f"{prefix}-{seq:04d}"
    db.execute("""INSERT INTO imports.batches(id,source,fingerprint,filename,sheet,first_row,last_row,total)
                VALUES(?,?,?,?,?,?,?,?)""",
               (batch,source,fingerprint.lower(),filename,sheet,entries[0]["row_no"],entries[-1]["row_no"],len(entries)))
    new = 0
    for item in entries:
        trade = item["trade_no"].strip()
        require(trade and trade != "/", f"请核对第 {item['row_no']} 行交易单号")
        existing = db.execute("""SELECT id,occurred,amount_cents,direction FROM imports.review_items
                              WHERE source=? AND trade_no=?""", (source,trade)).fetchone()
        posted = db.execute("SELECT 1 FROM transactions WHERE source=? AND trade_no=?", (source,trade)).fetchone()
        if existing:
            require(tuple(existing)[1:] == (item["at"],item["amount_cents"],item["direction"]),
                    f"第 {item['row_no']} 行单号相同但交易内容不符，请核对")
            key = existing[0]
        elif posted:
            key = None
        else:
            issues = list(item["issues"])
            matches = db.execute("""SELECT id FROM transactions WHERE amount_cents=? AND day=? AND voided=0
                                    AND kind=?""", (item["amount_cents"],item["at"][:10],item["direction"])).fetchall()
            if matches:
                issues.append("与已入账的 " + "、".join(r[0] for r in matches) + " 同日同额，核对是否已记过。")
            if not item["proposal"] and not issues:
                issues.append("缺少分类建议，需核实用途。")
            key = db.execute("""INSERT INTO imports.review_items(batch_id,source,trade_no,source_row,occurred,direction,
                      amount_cents,summary,raw_json,issues_json,proposal_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                     (batch,source,trade,item["row_no"],item["at"],item["direction"],item["amount_cents"],
                      item["summary"],dump(item["raw"]),dump(issues),dump(item["proposal"]))).lastrowid
            new += 1
        db.execute("INSERT INTO imports.batch_rows VALUES(?,?,?,?)",
                   (batch,item["row_no"],key,int(bool(existing or posted))))
    db.execute("UPDATE imports.batches SET added=? WHERE id=?", (new,batch))
    return {"批次":batch,"来源":source,"源记录":len(entries),"新增待审核":new,"已存在":len(entries)-new}


def inbox(db):
    if not available(db):
        return []
    drafts = party_drafts.load(db)
    result = []
    for r in db.execute("""SELECT id,source_row,batch_id,source,occurred,direction,summary,amount_cents,
                                  status,issues_json,proposal_json,decision,posted_ids
                           FROM imports.review_items ORDER BY id"""):
        # Keep the original flags separate. Old and new pending proposals use the
        # same checks, without rewriting a source row or inventing an explanation.
        issues = json.loads(r["issues_json"])
        proposal = json.loads(r["proposal_json"])
        draft = drafts.get(r["id"], (0, None))[1] if r["status"] == "待审核" else None
        needs_note = bool(issues) and r["status"] == "待审核"
        missing = []
        if r["status"] == "待审核":
            if r["amount_cents"] == 0:
                missing = []
            elif not proposal:
                missing = ["分录"]
                issues.append("请核实交易类型，填写分录及实际账户。")
            else:
                missing = list(dict.fromkeys(field for line in proposal for field in missing_details(line)))
                if (draft and draft.get("性质")=="支出" and draft.get("支出用途") in PURPOSES
                        and len(proposal)==1 and proposal[0].get("类型")=="支出"):
                    missing = [field for field in missing if field!="支出用途"]
                if missing:
                    issues.append("请补齐或核对" + "、".join(missing) + "。")
        result.append({"编号":r["id"], "原表行":r["source_row"], "批次":r["batch_id"],"来源":canonical(r["source"]),
                       "日期":r["occurred"], "方向":r["direction"], "摘要":r["summary"],
                       "金额":fmt(yuan(r["amount_cents"])), "状态":r["status"], "疑点":issues,
                       "待补字段":missing, "需说明":needs_note, "建议":proposal, **({"草稿":draft} if draft else {}),
                       "说明":r["decision"], "已记编号":json.loads(r["posted_ids"] or "[]")})
    refund_links.annotate(db, result)
    return result


def counts(items):
    pending = [i for i in items if i["状态"]=="待审核"]
    states = Counter(i["状态"] for i in items)
    return {"待审核":len(pending), "其中有疑点":sum(bool(i["疑点"]) for i in pending),
            "已入账":states["已入账"], "已排除":states["已排除"]}


def decide(db, decisions):
    require(available(db) and isinstance(decisions,list) and decisions, "没有可处理的审核记录")
    pairs = refund_links.links(db)
    changed = []
    for decision in decisions:
        require(isinstance(decision,dict) and set(decision) <= {"编号","操作","说明","分录","支出用途"}, "审核字段不符")
        key = decision["编号"]
        require(type(key) is int, "请使用数字审核编号")
        r = db.execute("SELECT * FROM imports.review_items WHERE id=? AND status='待审核'",(key,)).fetchone()
        require(r, f"第 {key} 笔不存在或已经审核过")
        require(isinstance(decision.get("说明", ""), str), "审核说明请填写文本")
        note = decision.get("说明","").strip()
        posted = []
        op = decision["操作"]
        if op == "排除":
            require(note and not {"分录","支出用途"}.intersection(decision), "排除需提供说明且不填写分录或支出用途")
            refund_links.check_review(db, pairs, key, None)
            status = "已排除"
        else:
            require(op == "通过", "审核操作应为通过或排除")
            require(r["amount_cents"] > 0, "零元记录只供核对，不可入账")
            require(note or not json.loads(r["issues_json"]), f"请记录第 {key} 笔疑点的核实结果")
            lines = decision.get("分录", json.loads(r["proposal_json"]))
            require(isinstance(lines,list) and lines, f"第 {key} 笔需要明确分录")
            require(all(isinstance(line,dict) and not (set(line) & {"操作","id","来源","订单号","日期","时间"})
                        for line in lines), "分录不能更改原始交易身份或日期")
            if "支出用途" in decision:
                require("分录" not in decision, f"第 {key} 笔请在自定义分录内填写支出用途")
                expenses = [line for line in lines if line.get("类型") == "支出"]
                require(len(expenses) == 1, f"第 {key} 笔只有建议中恰有一项支出时可单独指定支出用途")
                require(decision["支出用途"] in PURPOSES, f"第 {key} 笔支出用途请选择" + "、".join(PURPOSES))
                expenses[0]["支出用途"] = decision["支出用途"]
            require(sum(cents(line["金额"]) for line in lines) == r["amount_cents"], "分录合计与原金额不符")
            if key in pairs:
                lines = [dict(line) for line in lines]
            refund_links.check_review(db, pairs, key, lines)
            records = []
            for n,line in enumerate(lines,1):
                missing = missing_details(line)
                require(not missing, f"第 {key} 笔第 {n} 项请补齐或核对" + "、".join(missing))
                trade = r["trade_no"] + (f":{n}" if n>1 else "")
                records.append({**line, "日期":r["occurred"][:10],"时间":r["occurred"][11:16],
                                "来源":r["source"],"订单号":trade})
            db.execute("""INSERT OR IGNORE INTO main.import_batches(id,item_count,created_at)
                        SELECT id,added,created_at FROM imports.batches WHERE id=?""", (r["batch_id"],))
            posted = [v["id"] for v in post(db, records, reviewed_batch=r["batch_id"])]
            status = "已入账"
        db.execute("""UPDATE imports.review_items SET status=?,decision=?,posted_ids=?,reviewed_at=CURRENT_TIMESTAMP
                      WHERE id=?""", (status,note,dump(posted),key))
        update = {"编号":key,"来源":canonical(r["source"]),"状态":status,"已记编号":posted}
        db.execute("INSERT INTO imports.history(item_id,action,details) VALUES(?,?,?)",
                   (key,op,dump({**update,"说明":note})))
        changed.append(update)
    return changed


def review_page(items, test=False):
    totals = counts(items)
    pending = [r for r in items if r["状态"] == "待审核"]
    grouped = {}
    amounts = Counter()
    for r in pending:
        if r["金额"] != "0.00":
            amounts[r["方向"]] += cents(r["金额"])
        if r["疑点"]:
            split = r["摘要"] == "零钱提现" and len(r["建议"]) == 2
            issues = tuple(None if split and issue.startswith("若原金额已含") else issue
                           for issue in r["疑点"])
            grouped.setdefault((r["来源"], r["批次"], issues), []).append(r)
    def ids(lines):
        return "、".join(str(r["编号"]) for r in lines)

    def relation(r):
        if parent := r.get("关联原单"):
            return f" · 原支出 {parent['批次']} 第 {parent['编号']} 笔（{parent['状态']}）"
        if refunds := r.get("关联退款"):
            return " · 关联退款 " + "、".join(f"{x['编号']}（{x['金额']} 元，{x['状态']}）" for x in refunds)
        return ""

    def suggestion(r):
        if draft := r.get("草稿"):
            parts = [draft[k] for k in ("性质","一级分类","二级分类","支出用途") if draft.get(k)]
            if draft["性质"] == "退款":
                parts.append(draft.get("账户") or "到账账户待核对")
            if draft.get("项目"):
                parts.append("项目 · " + draft["项目"])
            if draft.get("报销账户"):
                parts.append("报销账户 · " + draft["报销账户"])
            if draft.get("转出账户") and draft.get("转入账户"):
                parts.append(draft["转出账户"] + " → " + draft["转入账户"])
                if draft.get("说明"):
                    parts.append(draft["说明"])
            if draft.get("性质") == "支出" and not draft.get("支出用途"):
                parts.append("用途待核实")
                if draft.get("说明"):
                    parts.append(draft["说明"])
            if len(r["建议"])==1 and r["建议"][0].get("类型")==draft.get("性质") and r["建议"][0].get("账户"):
                parts.append(r["建议"][0]["账户"])
            return "分类草稿 · " + " / ".join(parts)
        labels = []
        for p in r["建议"]:
            category = " / ".join(p[k] for k in ("一级分类","二级分类") if p.get(k) not in ("—",None))
            label = category or p["类型"]
            if len(r["建议"])>1:
                label += " " + fmt(yuan(cents(p["金额"])))
            missing = missing_details(p)
            if p["类型"] == "支出":
                label += " · " + ("用途待补" if "支出用途" in missing else p["支出用途"])
            label += " · " + " → ".join(
                k + "待核对" if k in missing else p[k] for k in account_fields(p))
            labels.append(label)
        return "，".join(labels) or "待确认类型与账户"

    title = "账单审核" + (" · 测试" if test else "")
    body = ["---", "tags: [财务, 导入审核]", "storage: SQLite", f"updated: {TODAY}", "---", "",
            f"# {title}", "",
            f"**待审核 {len(pending)} 笔**　其中 {totals['其中有疑点']} 笔有疑点，"
            f"{len(pending)-totals['其中有疑点']} 笔未发现疑点。已入账 {totals['已入账']} 笔，已排除 {totals['已排除']} 笔。", "",
            ("> 本次在独立测试库中审核，任何操作均不影响正式账本。" if test else
             "> 未通过审核的流水不影响个人收支、预算或账户余额。"),
            "> 通过对话按编号审核。只处理你明确指定的记录，其余继续保留。", ""]
    if grouped:
        body.extend([f"## 集中核对 · {len(grouped)} 组", ""])
        for (source, batch, issues), lines in grouped.items():
            reason = " ".join(issue for issue in issues if issue)
            if None in issues:
                amounts_by_id = "，".join(
                    f"第 {r['编号']} 笔预计到账 {fmt(yuan(cents(r['建议'][0]['金额'])))} 元"
                    for r in lines)
                reason = f"核对提现原额是否已含手续费。按已含手续费试算，{amounts_by_id}。" + reason
            summary = " · " + _safe(lines[0]["摘要"]) if len({r["摘要"] for r in lines}) == 1 else ""
            body.append(f"- **第 {ids(lines)} 笔{summary}**　{source} · {batch}　{_safe(reason)}")
        body.append("")
    normal = [r for r in pending if not r["疑点"]]
    if normal:
        body.extend([f"第 {ids(normal)} 笔暂未发现疑点，可一起审核。", ""])
    if pending:
        body.extend(["## 待审核明细", "",
                     "支出用途可选" + "、".join(PURPOSES) + "。收支填写实际账户，转账和还款填写不同的转出、转入账户。",
                     "退款和报销回款要关联原单，填写实际到账账户。公司代报销的垫付款和回款均不计入个人收支。",
                     "仅缺字段的记录补齐后可审核，另有疑点时还需说明核实结果。", "",
                     _table("编号 来源 批次 原表行 交易时间 摘要 收支 金额（元） 状态 疑点 建议处理", [
                             [r["编号"],r["来源"],r["批次"],r["原表行"],r["日期"],_safe(r["摘要"]),r["方向"],r["金额"],r["状态"],
                              "**需说明**" if r.get("需说明", r["疑点"]) else "需补齐" if r["疑点"] else "未发现",
                              _safe(suggestion(r) + relation(r))] for r in pending], (7,)),
                     "", "原表的待审金额合计为" +
                     "，".join(f"{k} {fmt(yuan(amounts[k]))} 元" for k in ("收入","支出","不计收支"))+
                     "。这些金额未计入个人收支。",""])
    done = [r for r in items if r["状态"] != "待审核"]
    if done:
        body.extend(["## 审核记录", "", _table("编号 来源 批次 日期 摘要 金额（元） 结果 说明 账本编号", [
            [r["编号"],r["来源"],r["批次"],r["日期"],_safe(r["摘要"]),r["金额"],r["状态"],_safe((r["说明"] or "见账本分录") + relation(r)),
             "、".join(r["已记编号"]) or "—"] for r in done], (5,)), ""])
    body.append("本页由审核记录生成，修改请在对话中说明。")
    return "\n".join(body)+"\n"

