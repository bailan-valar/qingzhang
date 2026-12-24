"""Read-only, JSON-safe projection of the local ledger and its two import catalogs."""
import _bootstrap  # noqa: F401
from collections import Counter
import json
import re
import sqlite3
from types import SimpleNamespace

import ledger
from accounting import COMPANY, EMPTY, account_fields
from party_drafts import public_name
from plugin_bridge import TEST_FOLDER
from storage import cents


_PLATE = re.compile(
    r"[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领]"
    r"[\s·.\-]*[A-Z](?:[\s·.\-]*[A-Z0-9挂学警港澳使领]){5,6}", re.I
)
_ORDER = re.compile(r"((?:订单|交易|商户单|支付单|流水|缴款单|凭证)(?:编号|号|ID)[：:#\s]*)[a-z0-9_-]+", re.I)
_REFERENCE = re.compile(r"(?=[A-Za-z0-9_\-]*\d)[A-Za-z0-9_\-]{14,}")


def _text(value, order=""):
    if value is None or value in ("", "/", EMPTY):
        return ""
    text = " ".join(str(value).split())
    if order and len(order) > 4:
        # The ledger appends :2, :3, ... to the original number on split lines.
        text = text.replace(order, "****")
        base = re.sub(r":\d+$", "", order)
        if len(base) > 4 and base != order:
            text = text.replace(base, "****")
    text = _ORDER.sub(r"\1****", text)
    text = _PLATE.sub("车牌已隐藏", text)
    text = _REFERENCE.sub("****", text)
    return public_name(text)


def _account_labels(rows, balances):
    """Use one unique, sanitized label for each account on both sides and its anchor."""
    labels = {name: _text(name) for name in balances}
    for row in rows:
        for key in account_fields(row):
            name = row[key]
            labels[name] = _text(labels.get(name, name), row.get("订单号"))
    counts = Counter(labels.values())
    taken = set(labels.values())
    index = Counter()
    for name, label in sorted(labels.items()):
        if not label or name == label or counts[label] == 1:
            continue
        # A masked label may also match an unmasked name or an existing suffix.
        while True:
            index[label] += 1
            candidate = f"{label}〔{index[label]}〕"
            if candidate not in taken:
                labels[name] = candidate
                taken.add(candidate)
                break
    return labels


def _transactions():
    # Use show's validated snapshot and details so movements and anchors reflect
    # a single read transaction, even if a new entry is posted concurrently.
    with ledger.connect(ledger.Ledger(None).path) as db:
        db.execute("BEGIN")
        records, _, _, balances = ledger.snapshot(db)
    rows = list(ledger.details(records, SimpleNamespace(month=None)))
    labels = _account_labels(rows, balances)
    # The stored anchor is an end-of-day balance, not the current balance.
    # cents() accepts positive payments only. Anchors may be zero or negative.
    bases = [{"name": labels[name], "date": day, "amount": int(anchor * 100)}
             for name, (day, anchor, _) in sorted(balances.items())]
    refunds, returns = Counter(), Counter()
    for raw in rows:
        if raw["类型"] == "退款":
            refunds[raw["原单"]] += cents(raw["金额"])
        elif raw["类型"] == "报销回款":
            returns[raw["原单"]] += cents(raw["金额"])

    result = []
    for raw in rows:
        key, kind, amount = raw["id"], raw["类型"], cents(raw["金额"])
        net = amount - refunds[key] if kind in ("收入", "支出") else 0
        purpose = raw.get("支出用途", raw.get("原单用途"))
        advance = kind == "支出" and purpose == COMPANY

        def field(name):
            return _text(raw.get(name), raw.get("订单号"))

        result.append({
            "id": key, "date": raw["日期"], "time": _text(raw["时间"]), "kind": kind,
            "amount": amount, "net": net, "outstanding": net - returns[key] if advance else 0,
            "category": field("一级分类"), "sub": field("二级分类"), "purpose": _text(purpose),
            "account": labels[raw.get("账户") or raw["转出账户"]],
            "toAccount": labels.get(raw.get("转入账户"), ""),
            "party": field("商户"), "memo": field("备注"), "project": field("项目"),
            "source": raw["来源"], "original": raw.get("原单", ""),
        })
    return sorted(result, key=lambda r: (r["date"], r["time"]), reverse=True), bases


def _suggestion(item):
    if item["状态"] != "待审核":
        return item["说明"] or ""
    lines = [item["草稿"]] if item.get("草稿") else item["建议"]
    fields = ("类型", "性质", "一级分类", "二级分类", "支出用途", "项目",
              "报销账户", "转出账户", "转入账户", "说明")
    labels = [" · ".join(str(line[k]) for k in fields if line.get(k)) for line in lines]
    return " / ".join(labels) or item["摘要"]


def _catalog(book, scope):
    with ledger.connect(book.path) as db:
        book.attach_catalog(db)
        db.execute("BEGIN")
        batches = [
            {"scope": scope, "id": b["编号"], "source": b["来源"], "date": b["导入时间"][:16],
             "total": b["读取"], "added": b["新增"], "ids": b["范围编号"]}
            for b in ledger.batches(db)
        ]
        # One item may occur in several overlapping batches. Preserve each batch's
        # membership above but include only the item's first occurrence below.
        inbox = {item["编号"]: item for item in ledger.inbox(db)}
        result = []
        for key, order, amount, data in db.execute(
                "SELECT id,trade_no,amount_cents,raw_json FROM imports.review_items "
                "ORDER BY occurred DESC, id DESC"):
            raw, item = json.loads(data), inbox[key]
            links = [r["编号"] for r in item.get("关联退款", [])]
            if item.get("关联原单"):
                links.append(item["关联原单"]["编号"])
            result.append({
                "id": key, "scope": scope, "batch": item["批次"], "source": item["来源"],
                "row": item["原表行"], "date": item["日期"][:10], "time": item["日期"][11:19],
                "kind": item["方向"], "amount": amount,
                "party": _text(raw.get("交易对方"), order),
                "product": _text(raw.get("商品说明") or raw.get("商品"), order),
                "account": _text(raw.get("收/付款方式") or raw.get("支付方式"), order),
                "state": _text(raw.get("交易状态") or raw.get("当前状态"), order),
                "status": item["状态"], "issues": [_text(s, order) for s in item["疑点"]],
                "links": links, "suggestion": _text(_suggestion(item), order),
                "posted": item["已记编号"],
            })
    return result, batches


def load_data():
    """Load independent snapshots. Unavailable sources never fall back to a different scope."""
    data = {"ledger": [], "accountBases": [], "imports": [], "batches": [], "warnings": []}
    errors = (OSError, sqlite3.Error, ValueError, TypeError, KeyError, OverflowError)
    try:
        data["ledger"], data["accountBases"] = _transactions()
    except errors:
        data["warnings"].append("正式账本不可用，暂无法统计已入账的收支。")
    for scope, label, home in (("live", "正式", None),
                               ("test", "测试", ledger.HOME / "导入测试" / TEST_FOLDER)):
        try:
            book = ledger.Ledger(home)
            if not book.catalog.is_file():
                data["warnings"].append(f"未找到{label}导入记录库。")
                continue
            imports, batches = _catalog(book, scope)
            data["imports"].extend(imports)
            data["batches"].extend(batches)
        except errors:
            data["warnings"].append(f"{label}导入记录库不可用，该库的批次和明细未显示。")
    data["imports"].sort(key=lambda r: (r["date"], r["time"]), reverse=True)
    data["batches"].sort(key=lambda b: b["date"], reverse=True)
    return data
