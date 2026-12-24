"""Read the selected WeChat rows as review candidates. Never post ledger entries."""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re

from accounting import money, require
from sources import card_from_export, purchase_details


HEADERS = ("交易时间", "交易类型", "交易对方", "商品", "收/支", "金额(元)", "支付方式",
           "当前状态", "交易单号", "商户单号", "备注")
WALLET = "微信零钱"


def _yuan(cents):
    return f"{Decimal(cents) / 100:.2f}"


def _masked(value):
    # Avoid storing raw card, order or phone numbers in free text.
    return re.sub(r"\d(?:[ -]?\d){10,}", "****", str(value or "").strip())


def _account(value):
    if value in ("零钱", WALLET):
        return WALLET
    if value == "零钱通":
        return "微信零钱通"
    return card_from_export(value)


def _withdrawal(item):
    raw, amount = item["raw"], item["amount_cents"]
    item["summary"] = "零钱提现"
    if raw["当前状态"] != "提现已到账" or item["direction"] != "不计收支":
        item["issues"].append("核对提现是否到账和原表收支标记。")
        return
    target = _account(raw["支付方式"])
    fee_match = re.search(r"服务费\s*[:：]?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.])", raw["备注"])
    if not target or target == WALLET or not fee_match:
        item["issues"].append("核对提现到账账户、到账本金和手续费。")
        return
    fee = int(Decimal(fee_match[1]) * 100)
    if fee >= amount:
        item["issues"].append("服务费不低于提现金额，请核对原始数据。")
        return
    principal = _yuan(amount - fee)
    item["issues"].append(f"若原金额已含 {_yuan(fee)} 元服务费，请核对银行卡实际到账是否为 {principal} 元。")
    item["proposal"].append({"类型": "转账", "金额": principal, "转出账户": WALLET,
                             "转入账户": target, "备注": "零钱提现"})
    if fee:
        item["proposal"].append({"类型": "支出", "金额": _yuan(fee), "账户": WALLET,
                                 "一级分类": "金融费用", "二级分类": "手续费", "备注": "提现服务费"})


def _classify(item):
    r = item["raw"]
    kind, party, state = r["交易类型"], r["交易对方"], r["当前状态"]
    direction, amount = item["direction"], _yuan(item["amount_cents"])
    issues = item["issues"]
    if kind == "零钱提现":
        _withdrawal(item)
    elif kind == "转账":
        item["summary"] = "个人转账"
        if "保洁" in party:
            item["summary"] = "转给保洁联系人" if direction == "支出" else "保洁联系人转账"
            issues.append("对方名称含“保洁”，核对是否为个人保洁费及实际用途。")
        else:
            issues.append("核对转账用途，区分个人收支、借还款及代收代付。")
        if state not in ("已存入零钱", "对方已收钱"):
            issues.append("核对收款状态和资金实际去向。")
    elif kind == "微信红包" and direction == "收入" and state == "已存入零钱":
        item["summary"] = "微信红包"
        item["proposal"].append({"类型": "收入", "金额": amount, "账户": WALLET,
                                 "一级分类": "红包收入", "备注": "微信红包"})
    elif kind == "商户消费" and direction == "支出" and state == "支付成功":
        account = _account(r["支付方式"])
        if not account:
            issues.append("付款账户未识别，请核对扣款渠道。")
        if party == "顺丰速运" and "运费" in r["商品"]:
            category, sub = "其他", "快递运费"
        elif party == "蜜雪冰城":
            category, sub = "吃", "零食饮料"
        elif party == "京东":
            category, sub = "日用购物", "—"
            issues.append("请核对京东订单的实际商品与品类，暂按日用购物建议。")
        else:
            item["summary"] = "商户消费"
            issues.append("核对商品用途、所属账本及支出分类。")
            return
        item["summary"] = party
        entry = {"类型": "支出", "金额": amount, "一级分类": category, "二级分类": sub, **purchase_details(r)}
        if account:
            entry["账户"] = account
        item["proposal"].append(entry)
    else:
        issues.append("核对交易状态、收支方向和用途，尚无适用的分类规则。")


def _link_transfers(items):
    groups = defaultdict(list)
    for item in items:
        party = item["raw"]["交易对方"]
        if item["raw"]["交易类型"] == "转账" and party not in ("", "/", "—", "****"):
            groups[party, item["amount_cents"]].append(item)
    for group in groups.values():
        if len(group) < 2:
            continue
        incoming = sorted((r for r in group if r["direction"] == "收入"), key=lambda r: r["at"])
        outgoing = [r for r in group if r["direction"] == "支出"]
        if not incoming and not outgoing:
            continue
        positions = "、".join(str(r["row_no"]) for r in group)
        detail = f"Excel 第 {positions} 行是同一联系人同额转账，转入 {len(incoming)} 笔、转出 {len(outgoing)} 笔。"
        if len(incoming) == 2 and incoming[0]["trade_no"] != incoming[1]["trade_no"]:
            t1, t2 = (datetime.fromisoformat(r["at"]) for r in incoming)
            detail += f"两笔转入相隔 {int((t2-t1).total_seconds())} 秒，交易单号不同，分别保留。"
        for item in group:
            item["issues"].append(detail + "请确认是否关联及各笔款项性质。")


def _candidate(n, values):
    trade_no = values["交易单号"]
    require(isinstance(trade_no, str) and trade_no.strip() not in ("", "/"),
            f"第 {n} 行微信交易单号缺失或非文本，无法安全查重")
    try:
        when = datetime.fromisoformat(str(values["交易时间"]).strip())
        cents = int(money(str(values["金额(元)"]).strip().lstrip("¥￥")) * 100)
    except ValueError as err:
        raise ValueError(f"第 {n} 行交易时间或金额格式异常") from err
    raw = {key: _masked(v) for key, v in values.items() if key not in ("商户单号", "交易单号")}
    raw["交易时间"] = when.strftime("%Y-%m-%d %H:%M:%S")
    raw["金额(元)"] = _yuan(cents)
    direction = raw["收/支"]
    issues = []
    if direction not in ("收入", "支出"):
        if direction not in ("/", "不计收支"):
            issues.append("未识别收支标记，核对原表方向。")
        direction = "不计收支"
    item = dict(row_no=n, at=raw["交易时间"], direction=direction, amount_cents=cents,
                trade_no=trade_no.strip(), summary="微信交易", raw=raw, issues=issues, proposal=[])
    _classify(item)
    return item


def read_wechat(path: Path, limit: int) -> tuple[str, list[dict]]:
    """Read up to limit nonempty source rows in export order, including unresolved transactions."""
    from openpyxl import load_workbook

    require(type(limit) is int and limit > 0, "读取笔数须为正整数")
    data = Path(path).read_bytes()
    book = load_workbook(BytesIO(data), read_only=True, data_only=False, keep_links=False)
    items = []
    try:
        rows = enumerate(book.worksheets[0].iter_rows(max_col=len(HEADERS)), start=1)
        sheet_name = book.worksheets[0].title
        for _, cells in rows:
            if tuple(str(c.value).strip() for c in cells) == HEADERS:
                break
        else:
            raise ValueError("未找到微信支付标准账单表头")
        for n, cells in rows:
            if all(c.value in (None, "") for c in cells):
                continue
            require(all(c.data_type not in ("f", "e") for c in cells), f"第 {n} 行包含公式或错误值")
            items.append(_candidate(n, dict(zip(HEADERS, (c.value for c in cells)))))
            if len(items) == limit:
                break
    finally:
        book.close()
    require(items, "所选文件没有账单明细")
    _link_transfers(items)
    for item in items:
        item["sheet"] = sheet_name
    return sha256(data).hexdigest(), items
