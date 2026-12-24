"""Read a standard Alipay export into review candidates without posting any entries."""
import csv
from datetime import datetime
from hashlib import sha256
from io import StringIO
from pathlib import Path
import re

from accounting import money, require
from sources import card_from_export, purchase_details


REQUIRED = {"交易时间", "交易对方", "交易订单号", "金额", "收/支", "交易状态"}
ALIASES = {"金额(元)": "金额", "金额（元）": "金额", "收／支": "收/支"}
ACCOUNTS = {"账户余额": "支付宝余额", "余额": "支付宝余额", "支付宝余额": "支付宝余额",
            "余额宝": "余额宝", "花呗": "花呗"}


def _classify(raw, direction, issues):
    status = raw["交易状态"]
    category = raw.get("交易分类", "")
    product = raw.get("商品说明", "")
    context = " ".join((status, category, product))
    if "退款" in context or "退回" in status:
        issues.append("核对原消费、退款金额和到账状态，避免把退款算作收入。")
        return "支付宝退款", []
    if status == "等待确认收货":
        issues.append("订单还在等待确认收货，请核对实际扣款、后续退款和订单最终状态。")
        return "等待确认收货", []
    if status not in ("交易成功", "支付成功"):
        issues.append("交易状态未确认为成功，请核对是否实际扣款或到账。")
    # Specific items can contradict broad export categories like 充值缴费 and 投资理财.
    if category == "充值缴费" and "社保费缴纳" in product and direction == "支出":
        issues.append("商品说明为社保缴费，请核对缴费对象、实际承担人及支出用途。")
        return "社保缴费", []
    if category == "投资理财" and "收益发放" in product and direction == "不计收支":
        issues.append("原表标为不计收支，请核对收益是否已到账、是否已记录，以及是否单列投资收益。")
        return "理财收益发放", []
    if re.search("转账|转帐|还款|提现|充值|红包|借款|理财|申购|赎回", context):
        issues.append("核对转入及转出账户和资金用途，区分自有资金划转、借还款和个人收支。")
        return "支付宝资金往来", []
    if direction == "不计收支":
        issues.append("原表未列为收入或支出，核对是否涉及内部划转或其他资金变动。")
    if issues:
        return "支付宝交易", []
    suggestion = None
    if direction == "支出":
        if category == "爱车养车" and "停车缴费" in product:
            suggestion = ("停车缴费", "出行", "停车")
        elif category == "保险" and "保费" in product:
            suggestion = ("保险缴费", "金融费用", "保险")
        elif category in {"餐饮美食", "餐饮外卖", "餐饮"} or "餐饮外卖" in product:
            if re.search(r"等\s*\d+\s*类商品", product):
                issues.append("原表列为餐饮，但商品说明包含多类商品，请核对购物明细、分类和用途。")
                return "多类商品合购", []
            suggestion = ("餐饮消费", "吃", "餐饮外卖")
    if suggestion:
        summary, main, sub = suggestion
        proposal = {"类型": "支出", "金额": raw["金额"], "一级分类": main, "二级分类": sub,
                    **purchase_details(raw)}
        payment = raw.get("收/付款方式")
        account = ACCOUNTS.get(payment) or card_from_export(payment)
        if account:
            proposal["账户"] = account
        else:
            issues.append("付款账户未识别，请核对实际扣款渠道。")
        return summary, [proposal]
    if direction == "支出" and category in {"文化休闲", "日用百货"}:
        issues.append("请核对具体购买项目、消费分类及支出用途。")
        return category, []
    issues.append("核对收入性质及分类。" if direction == "收入" else "核对实际商品、用途及支出分类。")
    return "支付宝交易", []


def _candidate(n, fields):
    order = fields["交易订单号"].replace("\t", "").strip()
    require(order not in ("", "/", "—"), f"第 {n} 行支付宝交易订单号缺失，无法查重")
    try:
        at = datetime.fromisoformat(fields["交易时间"].replace("/", "-")).strftime("%Y-%m-%d %H:%M:%S")
        value = fields["金额"].lstrip("¥￥").strip()
        # Free orders and credit holds are real statement rows, not ledger entries.
        amount = 0 if re.fullmatch(r"0+(?:\.0{1,2})?", value) else money(value)
    except ValueError as exc:
        raise ValueError(f"第 {n} 行交易时间异常或金额不是精确到分的正数") from exc
    raw = {name: re.sub(r"\d(?:[ -]?\d){10,}", "****", value) for name, value in fields.items()
           if name and name not in ("交易订单号", "商家订单号", "商户订单号", "对方账号", "对方账户")}
    raw.update({"交易时间": at, "金额": f"{amount:.2f}"})
    direction = raw["收/支"]
    issues = []
    if direction not in ("收入", "支出"):
        if direction not in ("不计收支", "/", "不计入收支"):
            issues.append("核对原表中未识别的收支标记。")
        direction = "不计收支"
    if amount == 0:
        summary, proposal = "支付宝零元记录", []
        issues.append("原单金额为零，请核对原始状态及后续实扣。仅供核对，不可入账。")
    else:
        summary, proposal = _classify(raw, direction, issues)
    return dict(row_no=n, at=at, direction=direction, amount_cents=int(amount * 100),
                trade_no=order, summary=summary, raw=raw, issues=issues, proposal=proposal, sheet="CSV")


def read_alipay(path: Path, limit: int) -> tuple[str, list[dict]]:
    """Return at most limit rows in export order. Preserve order numbers as text."""
    require(type(limit) is int and limit > 0, "读取笔数须为正整数")
    data = Path(path).read_bytes()
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("gb18030")
    rows = csv.reader(StringIO(text, newline=""))
    for row in rows:
        header = [ALIASES.get(cell.strip(), cell.strip()) for cell in row]
        if REQUIRED.issubset(header):
            break
    else:
        raise ValueError("未找到支付宝标准账单表头")
    items = []
    while len(items) < limit:
        start = rows.line_num + 1
        row = next(rows, None)
        if row is None:
            break
        if not any(cell.strip() for cell in row):
            continue
        if row[0].strip().startswith("-----") and not any(cell.strip() for cell in row[1:]):
            break
        require(not any(cell.strip() for cell in row[len(header):]), f"第 {start} 行列数超出表头")
        row += [""] * (len(header) - len(row))
        items.append(_candidate(start, dict(zip(header, (cell.strip() for cell in row)))))
    require(items, "所选文件没有账单明细")
    return sha256(data).hexdigest(), items
