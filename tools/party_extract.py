"""Extract one exact, unmasked counterparty from a previously sampled, verified file."""
import _bootstrap  # noqa: F401
from collections import defaultdict
from datetime import datetime
import hashlib
import hmac
import json
from pathlib import Path
import re
from time import time
from types import SimpleNamespace

import alipay_reader
import ledger
import party_counts
import wechat_reader
from accounting import require
from sources import ALIPAY, WECHAT, canonical


def _file(db, source, batch):
    files = defaultdict(dict)
    for key, label, filename, digest in db.execute(
            "SELECT id,source,filename,fingerprint FROM imports.batches ORDER BY rowid DESC"):
        if canonical(label) == source and (not batch or key == batch):
            files[digest][filename] = None
    require(files, "所选批次没有对应来源的原文件")
    require(len(files)==1, "此来源有多份原文件，请从单个导入批次进入")
    digest, names = next(iter(files.items()))
    for name in names:
        data = party_counts._verified(source, [name], digest)
        if data is not None:
            return name, digest, data
    raise ValueError("原文件找不到或指纹已变化，请检查下载目录后重新预览")


def _candidates(source, party, data):
    wx = source == WECHAT
    order_field = "交易单号" if wx else "交易订单号"
    records, orders, selected = [], {}, set()
    zero = 0
    for n, sheet, values in party_counts._numbered_rows(source, data):
        row = party_counts._plain(values)
        order = row[order_field] if wx else row[order_field].replace("\t","").strip()
        match = row["交易对方"] == party
        if order:
            first = orders.setdefault(order,n)
            require(first==n or not (match or order in selected),
                    f"第 {first}、{n} 行交易单号重复，请单独核对")
        if not match:
            continue
        selected.add(order)
        require(party_counts._name(row)==party, "对方名称含账号或已遮掩，不能整组选入")
        require(order not in ("", "/", "—", "-") and isinstance(values[order_field],str),
                f"第 {n} 行交易单号缺失或非文本，请单独核对")
        require(row["收/支"] in ("收入","支出","不计收支","不计入收支","/")
                and row["当前状态" if wx else "交易状态"],
                f"第 {n} 行收支方向或交易状态异常，请单独核对")
        amount = row["金额(元)" if wx else "金额"].lstrip("¥￥").strip()
        try:
            if re.fullmatch(r"0+(?:\.0{1,2})?",amount):
                datetime.fromisoformat(row["交易时间"].replace("/","-"))
                zero += 1
                continue
            item = (wechat_reader if wx else alipay_reader)._candidate(n,values)
        except (KeyError, ValueError, TypeError, OverflowError) as exc:
            raise ValueError(f"第 {n} 行交易时间、金额或明细异常，请单独核对") from exc
        require(item["row_no"]==n and item["trade_no"]==order and item["raw"]["交易对方"]==party,
                f"第 {n} 行原始信息不一致，请单独核对")
        item["sheet"] = sheet
        records.append(item)
    require(records or zero, "原文件中未找到所选交易对方，请刷新列表")
    if wx:
        wechat_reader._link_transfers(records)
    return records, zero


def _exists(db, source, digest, row):
    key = source, row["trade_no"]
    existing = db.execute("""SELECT occurred,amount_cents,direction,raw_json,source_row,fingerprint
        FROM imports.review_items i JOIN imports.batches b ON b.id=i.batch_id
        WHERE i.source=? AND i.trade_no=?""",key).fetchone()
    conflict = f"第 {row['row_no']} 行交易单号与已有记录冲突，请单独核对"
    if existing:
        require((existing[0],existing[1],existing[2])==(row["at"],row["amount_cents"],row["direction"])
                and (existing["fingerprint"]!=digest or existing["source_row"]==row["row_no"])
                and json.loads(existing["raw_json"]) == row["raw"], conflict)
        return True
    posted = db.execute("""SELECT day,clock,amount_cents,kind,merchant FROM transactions
                            WHERE source=? AND trade_no=?""",key).fetchone()
    if posted:
        require(posted["day"]==row["at"][:10] and posted["clock"] in (None,row["at"][11:16])
                and posted["amount_cents"]==row["amount_cents"]
                and posted["kind"]==row["direction"]
                and posted["merchant"] in (None,row["raw"]["交易对方"]), conflict)
        return True
    return False


def _token(db, req, digest, fresh, zero):
    now = int(time())
    stamp = now
    if req["op"]=="extract-confirm":
        token = req.get("token")
        require(isinstance(token,str) and re.fullmatch(r"[0-9]{1,12}\.[0-9a-f]{64}",token),
                "请先预览，再确认选入待审核")
        stamp = int(token.partition(".")[0])
        require(0 <= now-stamp <= 300, "选入预览已过期，请重新预览")
    # No ticket files. Bind the preview to both databases, the export and the exact selection.
    key = hashlib.sha256(db.serialize(name="imports")).digest()
    payload = json.dumps(["party-extract-v1", stamp, req["scope"], req.get("batch"), req["来源"],
                          req["交易对方"], digest, ledger.digest(db.serialize()), fresh, zero],
                         sort_keys=True, ensure_ascii=False).encode("utf-8")
    return f"{stamp}." + hmac.digest(key,payload,"sha256").hex()


def _apply(db, req):
    source = req["来源"]
    filename, digest, data = _file(db,source,req.get("batch"))
    items, zero = _candidates(source,req["交易对方"],data)
    fresh = [r for r in items if not _exists(db,source,digest,r)]
    preview = req["op"]=="extract-preview"
    token = _token(db,req,digest,fresh,zero)
    require(preview or hmac.compare_digest(token,req["token"]), "选中范围或账单已变化，请重新预览")
    require(preview or fresh, "没有新增待审核记录，请刷新查看")
    result = {"ok":True, "count":len(items)+zero, "added":len(fresh), "existing":len(items)-len(fresh),
              "zero":zero, "token":token, "batchId":""}
    if fresh:
        args = SimpleNamespace(command="wechat" if source==WECHAT else "alipay",file=Path(filename))
        snapshot = ledger.digest(db.serialize())
        outcome = ledger.apply_request(db,args,(digest,fresh),preview)
        batch = outcome["批次"]
        rows = db.execute("""SELECT source_row,source,status,posted_ids FROM imports.review_items
                             WHERE batch_id=? ORDER BY source_row""",(batch,))
        require(outcome["新增待审核"]==len(fresh) and outcome["已存在"]==0
                and [tuple(r) for r in rows]==[(r["row_no"],source,"待审核",None) for r in fresh]
                and ledger.digest(db.serialize())==snapshot, "选入结果不一致，已取消本次操作")
        if not preview:
            result["batchId"] = batch
    return result


def handle(book, req):
    from plugin_bridge import _book, _preview
    op, source, party = req.get("op"),req.get("来源"),req.get("交易对方")
    require(op in ("extract-preview","extract-confirm") and source in (WECHAT,ALIPAY),
            "请选择已登记的来源和交易对方")
    allowed = {"op","scope","batch","来源","交易对方"}
    if op=="extract-confirm":
        allowed.add("token")
    require(set(req)<=allowed and (req.get("batch") is None or isinstance(req["batch"],str)),
            "请只指定账本、批次、来源和交易对方")
    require(isinstance(party,str) and party and party==party.strip()
            and not re.search(r"[*＊•●…]",party) and party_counts._name({"交易对方":party})==party
            and party not in ("微信红包","微信支付","支付宝","微信"),
            "请选取名称明确的交易对方，不能使用平台名、占位或遮掩名称")
    require(book.home==_book(req.get("scope")).home and book.catalog.is_file(), "请核对导入记录库")
    if op=="extract-preview":
        return _preview(book,req,apply=_apply)
    export = req["scope"]=="test"
    with ledger.connect(book.path,"rw") as db:
        db.execute("ATTACH DATABASE ? AS imports",(book.catalog.as_uri()+"?mode=rw",))
        db.execute("PRAGMA cache_spill=OFF")
        db.execute("BEGIN IMMEDIATE")
        out = _apply(db,req)
        book.catalog_plan(db)
        if export:
            book.catalog_plan(db,export=True)
        require(not db.execute("PRAGMA imports.foreign_key_check").fetchone(), "导入记录库关联异常")
        ledger.backup(book.catalog,book.backups/"导入记录库"/"previous.sqlite3")
        db.commit()
        try:
            book.publish_library(db,{},export=export)
        except Exception:
            return {**out, "ok":False, "committed":True,
                    "error":"已选入待审核，备份或报表刷新未完成，请勿重复提交。"}
        return out
