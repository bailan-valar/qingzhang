"""Single-request JSON bridge for the desktop Obsidian import review view."""
import _bootstrap  # noqa: F401
from contextlib import closing
from decimal import Decimal
import json
import re
import sqlite3
import sys
from types import SimpleNamespace

import ledger
import party_confirm
import party_counts
import party_drafts
from accounting import CATEGORIES, require
from review_queue import batches, counts, inbox
from storage import decode


TEST_FOLDER = "微信_20261213_前10条"
SCOPES = ("live", "test")
RAW_KEYS = ("交易时间", "交易类型", "交易分类", "交易对方", "商品", "商品说明", "收/支",
            "金额(元)", "金额", "支付方式", "收/付款方式", "当前状态", "交易状态", "备注")


def _book(scope):
    require(scope in SCOPES, "请选择正式库或测试库")
    return ledger.Ledger(ledger.HOME / "导入测试" / TEST_FOLDER if scope == "test" else None)


def _mask(value, trade=""):
    if isinstance(value, dict):
        masked = {k: _mask(v, trade) for k,v in value.items() if k not in ("订单号", "交易单号")}
        for field in ("交易对方","商户"):
            if isinstance(masked.get(field),str):
                masked[field] = party_drafts.public_name(masked[field])
        return masked
    if isinstance(value, list):
        return [_mask(v, trade) for v in value]
    if isinstance(value, str):
        if trade and len(trade) > 6:
            value = value.replace(trade, "****")
        return re.sub(r"\d(?:[ -]?\d){10,}", "****", value)
    return value


def _summary(db):
    # Use the same derived completeness checks as the individual cards.
    all_batches = batches(db)
    records = {r["编号"]: r for r in inbox(db)}
    for batch in all_batches:
        batch.update(counts([records[k] for k in dict.fromkeys(batch["范围编号"])]))
    totals = counts(records.values())
    return {"batches": all_batches, "pending": totals["待审核"], "flagged": totals["其中有疑点"],
            "total": len(records)}


def _list(scope):
    book = _book(scope)
    with ledger.connect(book.path) as db:
        book.attach_catalog(db)
        db.execute("BEGIN")
        return _summary(db)


def _version(scope, batch, row, drafts, item):
    # Bind the card to its exact source and state, including an overlapping import's batch.
    state = [scope, batch, dict(row)]
    if row["id"] in drafts:
        state.append(drafts[row["id"]])
    if item.get("关联原单") or item.get("关联退款"):
        state.append([item.get("关联原单"), item.get("关联退款")])
    payload = json.dumps(state, sort_keys=True, ensure_ascii=False)
    return ledger.digest(payload.encode("utf-8"))


def _rows(db, batch, key=None):
    sql = """SELECT i.*, b.fingerprint, b.created_at, q.row_no AS batch_row, q.repeated
             FROM imports.batch_rows q JOIN imports.batches b ON q.batch_id=b.id
             LEFT JOIN imports.review_items i ON i.id=q.item_id WHERE """
    sql += ("q.batch_id=:batch" if batch else
            "q.batch_id=i.batch_id AND q.row_no=i.source_row AND i.status='待审核'")
    if key is not None:
        sql += " AND q.item_id=:key"
    order = "q.row_no" if batch else "i.id"
    return db.execute(sql+" ORDER BY "+order, {"batch":batch, "key":key})


def _card(db, scope, batch, row, items, drafts, duplicates):
    info = {"本批行": row["batch_row"], "重复": bool(row["repeated"]), "草稿":None, "单独核对":[]}
    if row["id"] is None:
        return {**info, "编号":None, "原表行":row["batch_row"], "来源":batch["来源"],
                "批次":batch["编号"], "状态":"已去重", "摘要":"已有流水", "日期":"", "方向":"",
                "金额":"—", "建议":[], "疑点":[], "说明":"该单已在账本中，无需再次审核。",
                "已记编号":[], "原始":{}, "已记分录":[], "审核时间":"", "单号尾号":"", "版本":""}
    trade = row["trade_no"]
    raw = json.loads(row["raw_json"])
    item = items[row["id"]]
    original = {k:raw[k] for k in RAW_KEYS if raw.get(k) not in ("", None, "/", "—")}
    posted = []
    for key in item["已记编号"]:
        bill = db.execute("SELECT * FROM transactions WHERE id=?", (key,)).fetchone()
        if bill:
            posted.append({**decode(bill), "已撤销":bool(bill["voided"])})
    reviewed = row["reviewed_at"]
    if reviewed:
        reviewed = db.execute("SELECT datetime(?, '+8 hours')", (reviewed,)).fetchone()[0]
    card = {**info, **_mask(item, trade), "原始":_mask(original, trade),
            "已记分录":_mask(posted, trade), "审核时间":reviewed or "",
            "单号尾号":trade[-4:] if len(trade)>4 else "",
            "版本":_version(scope, batch["编号"], row, drafts, item)}
    if item["状态"] == "待审核":
        card["单独核对"] = party_drafts.reasons(card, raw, duplicates)
        if card["草稿"]:
            card["批审限制"] = party_confirm.block_reason(card)
    return card


def _cards(db, scope, batch_id=None, pending=False):
    """An all-batch query uses the original occurrence of each unique review item."""
    require(batch_id is None or isinstance(batch_id,str), "请检查批次")
    by_id = {b["编号"]:b for b in batches(db)}
    require(not batch_id or batch_id in by_id, "未找到该批次，请刷新导入记录")
    items = {i["编号"]:i for i in inbox(db)}
    batch = by_id.get(batch_id)
    if batch:
        batch.update(counts([items[key] for key in dict.fromkeys(batch["范围编号"])]))
    drafts, duplicates = party_drafts.load(db), party_drafts.duplicate_ids(db)
    cards, seen = [], set()
    for row in _rows(db,batch_id):
        if pending and (row["status"] != "待审核" or row["id"] in seen):
            continue
        seen.add(row["id"])
        cards.append(_card(db,scope,batch or by_id[row["batch_id"]],row,items,drafts,duplicates))
    return {"batch":batch, "items":cards}


def _detail(book, scope, batch_id, pending=False):
    with ledger.connect(book.path) as db:
        book.attach_catalog(db)
        db.execute("BEGIN")
        return _cards(db,scope,batch_id,pending)


def _matched_cards(db, req):
    """Rebuild the complete selection under the caller's snapshot or write lock."""
    scope = req.get("scope")
    rows = req.get("rows")
    require(scope in SCOPES and isinstance(rows,list) and rows, "请选择同一组的待审核记录")
    wanted = {}
    for item in rows:
        require(isinstance(item,dict) and set(item)=={"编号","版本"} and type(item["编号"]) is int
                and isinstance(item["版本"],str), "请检查所选编号和版本")
        require(item["编号"] not in wanted, "重复选择了同一笔交易")
        wanted[item["编号"]] = item["版本"]
    data = _cards(db,scope,req.get("batch"),pending=True)
    catalog = {card["编号"]:card for card in data["items"]}
    result, groups = [], set()
    for key, version in wanted.items():
        card = catalog.get(key)
        require(card and card["版本"]==version, "所选记录已有变化或不属于该批次，请刷新后再核对")
        groups.add((card["来源"],card["原始"].get("交易对方","").strip(),card["方向"]))
        result.append(card)
    require(len(groups)==1, "请只选择同一来源、同一交易对方和同一方向的记录")
    return result


def selected_cards(db, req, *, clearing=False):
    cards = _matched_cards(db, req)
    for card in cards:
        require(not card.get("关联原单"), "已关联原单的退款须单独核对，不能以普通草稿修改")
        if clearing:
            require(card["草稿"] is not None, "所选记录中有尚未设置草稿的交易")
        else:
            require(not card["单独核对"], f"第 {card['编号']} 笔需单独核对，不能批量处理")
    return cards


def _draft(book, req):
    fields = {"op","scope","batch","rows","draft"}
    if req["op"] == "review-hint":
        fields.update(("preserve","reference"))
    require("draft" in req and set(req) <= fields,
            "请只指定所选记录和分类草稿，清除时明确将草稿置空")
    draft = req["draft"]
    with ledger.connect(book.path, "rw") as db:
        db.execute("ATTACH DATABASE ? AS imports", (book.catalog.as_uri()+"?mode=rw",))
        db.execute("PRAGMA cache_spill=OFF")
        db.execute("BEGIN IMMEDIATE")
        if req["op"] == "review-hint":
            require(req["scope"] == "test" and req.get("batch"), "请指定测试批次")
            cards = _matched_cards(db, req)
            reference = None
            if "reference" in req:
                reference = _matched_cards(db, {**req, "rows":[req["reference"]]})[0]
            for card in cards:
                party_drafts.validate_hint(card, draft, preserve=req.get("preserve"), reference=reference)
        else:
            cards = selected_cards(db, req, clearing=draft is None)
            if draft is not None:
                party_drafts.validate(draft,cards[0]["方向"])
        if draft is not None:
            require(_mask(draft)==draft, "请勿在分类说明中填写完整账号、手机号或订单号")
        ledger.backup(book.catalog, book.backups/"导入记录库"/"草稿前.sqlite3")
        party_drafts.save(db, [c["编号"] for c in cards], draft)
        export = req["scope"] == "test"
        book.catalog_plan(db)
        if export:
            book.catalog_plan(db,export=True)
        require(not db.execute("PRAGMA imports.foreign_key_check").fetchone(), "导入记录库关联异常")
        db.commit()
        try:
            book.publish_library(db, {}, export=export)
        except Exception:
            return {"ok":False, "committed":True,
                    "error":"分类草稿已保存，页面刷新或备份未完成，请勿重复提交。"}
    return {"count":len(cards)}


def _apply(db, req):
    decision = req.get("decision")
    require(isinstance(decision,dict) and type(decision.get("编号")) is int, "请指定一笔审核记录")
    key = decision["编号"]
    batch, scope = req["batch"], req["scope"]
    drafts = party_drafts.load(db)
    item = next((i for i in inbox(db) if i["编号"] == key), {})
    versions = [_version(scope, batch, row, drafts, item) for row in _rows(db, batch, key)
                if row["status"] == "待审核"]
    require(versions, "这笔记录已处理或不属于该批次，请刷新")
    require(req.get("version") in versions, "这笔记录已有变化，请刷新后再核对")
    note = decision.get("说明","")
    require(isinstance(note, str) and len(note)<=2000, "审核说明应在 2000 字以内")
    require(_mask(decision) == decision, "请勿在审核说明或分录中填写完整账号、手机号或订单号")
    result = ledger.apply_request(db, SimpleNamespace(command="review"), [decision], req["op"]=="preview")
    change = result["审核结果"][0]
    return {"message": "预览校验通过，尚未保存" if req["op"]=="preview" else change["状态"],
            "status": change["状态"], "ids":change["已记编号"]}


def _preview(book, req, apply=_apply):
    # A consistent snapshot of both databases; validation runs entirely in memory.
    with ledger.connect(book.path) as src, closing(sqlite3.connect(":memory:")) as tmp:
        book.attach_catalog(src)
        src.execute("BEGIN")
        tmp.row_factory = sqlite3.Row
        tmp.execute("PRAGMA foreign_keys=ON")
        tmp.deserialize(src.serialize())
        tmp.execute("ATTACH DATABASE ':memory:' AS imports")
        tmp.deserialize(src.serialize(name="imports"), name="imports")
        return apply(tmp, req)


def _commit(book, req, apply=_apply):
    export = req["scope"] == "test"
    with ledger.connect(book.path, "rw") as db:
        # Open existing files only. Validate the version after taking the write lock.
        db.execute("ATTACH DATABASE ? AS imports", (book.catalog.as_uri()+"?mode=rw",))
        db.execute("PRAGMA cache_spill=OFF")
        db.execute("BEGIN IMMEDIATE")
        output = apply(db, req)
        book.catalog_plan(db)
        if export:
            book.catalog_plan(db, export=True)
        book.plan(ledger.snapshot(db), json.loads(book.manifest.read_bytes()), db)
        ledger.backup(book.catalog, book.backups/"导入记录库"/"previous.sqlite3")
        ledger.backup(book.path, book.backups/"previous.sqlite3")
        db.commit()
        try:
            book.publish_library(db, {}, export=export)
            book.publish(db, {}, archive=True)
        except Exception:
            return {"ok":False, "committed":True,
                    "error":"审核已保存，备份或报表刷新未完成。请勿重复提交，请在对话中重新同步。"}
        return output


def handle(req):
    try:
        require(isinstance(req, dict), "请求格式不正确")
        op = req.get("op")
        if op == "list":
            return {"ok":True, "scopes":{s:_list(s) for s in SCOPES}, "categories":sorted(CATEGORIES)}
        if op == "party-counts":
            return party_counts.handle(_book(req.get("scope")), req)
        if op in ("extract-preview", "extract-confirm"):
            import party_extract
            return party_extract.handle(_book(req.get("scope")), req)
        if op in ("group-preview", "group-commit"):
            return party_confirm.handle(_book(req.get("scope")), req)
        require(op in ("detail","preview","commit","parties","draft","review-hint"), "不支持的操作")
        scope, batch = req.get("scope"), req.get("batch")
        book = _book(scope)
        if op not in ("parties","draft"):
            require(isinstance(batch,str) and batch, "请选择批次")
        require(book.catalog.is_file(), "未找到指定导入记录库")
        if op in ("detail","parties"):
            result = _detail(book, scope, batch, pending=op=="parties")
        elif op in ("draft", "review-hint"):
            result = _draft(book, req)
        elif op == "preview":
            result = _preview(book, req)
        else:
            result = _commit(book, req)
        return {"ok":True, **result}
    except ValueError as exc:
        return {"ok":False, "error":_mask(str(exc))[:300]}
    except sqlite3.IntegrityError:
        return {"ok":False, "error":"交易重复或关联校验未通过，请刷新后核对"}
    except sqlite3.Error:
        return {"ok":False, "error":"账本暂时无法访问，请检查数据库后刷新"}
    except OSError:
        return {"ok":False, "error":"无法访问本地账本或报表，请检查文件权限后重试"}
    except (KeyError, AttributeError, TypeError, OverflowError):
        return {"ok":False, "error":"请检查审核字段、格式和金额"}


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"), parse_float=Decimal)
        response = handle(request)
        output = json.dumps(response, ensure_ascii=False).encode("utf-8")
    except Exception:
        output = json.dumps({"ok":False, "error":"无法处理请求，请刷新后重试"}).encode()
    sys.stdout.buffer.write(output)
