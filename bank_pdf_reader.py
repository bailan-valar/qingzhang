"""Read supported bank PDF statements as pending-import candidates.

The readers only extract plain text and never post to the ledger. Every row is
normalized into the same shape as the WeChat and Alipay readers and is sent to
the cloud as a pending record. PDFs are never modified.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
from pathlib import Path
import re


ABC_DEBIT_SOURCE = "农业银行导入"
ABC_CREDIT_SOURCE = "农业银行信用卡导入"
CMB_DEBIT_SOURCE = "招商银行导入"
CMB_CREDIT_SOURCE = "招商银行信用卡导入"
BANK_SOURCES = (ABC_DEBIT_SOURCE, ABC_CREDIT_SOURCE, CMB_DEBIT_SOURCE, CMB_CREDIT_SOURCE)

_ABC_DEBIT_LABELS = [
    "交易日期", "交易时间", "交易摘要", "交易金额", "本次余额",
    "对手信息", "日 志 号", "交易渠道", "交易附言",
]


def _text(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").replace("\xa0", " ").replace("\u200b", "")).strip()


def _clip(value: str, maximum: int) -> str:
    value = _text(value)
    return value if len(value) <= maximum else value[:maximum].rstrip()


def _signed_cents(value: str) -> int:
    text = _text(value).replace(",", "").replace("，", "")
    if not re.fullmatch(r"[+-]?\d+(?:\.\d{1,2})?", text):
        raise ValueError("账单金额格式异常，无法按分读取。")
    try:
        amount = Decimal(text) * 100
    except InvalidOperation as exc:
        raise ValueError("账单金额格式异常，无法按分读取。") from exc
    if amount != amount.to_integral_exact():
        raise ValueError("账单金额精度超过分，无法读取。")
    return int(amount)


def _iso_date(value: str, formats: tuple[str, ...], label: str) -> str:
    for fmt in formats:
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except (TypeError, ValueError):
            continue
    raise ValueError(f"{label}格式异常，无法读取账单日期。")


def _clock(value: str) -> str:
    value = value.strip()
    if not value:
        return ""
    if not re.fullmatch(r"\d{6}", value):
        raise ValueError("交易时间格式异常。")
    return f"{value[:2]}:{value[2:4]}:{value[4:6]}"


def _digest_key(*parts: object) -> str:
    return json.dumps(parts, ensure_ascii=False, separators=(",", ":"))


def _extract_pdf_pages(path: Path, *, mode: str = "layout") -> list[str]:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise RuntimeError("读取 PDF 账单需要 pypdf；请先安装 requirements.txt 中的依赖。") from exc
    try:
        reader = PdfReader(str(path))
    except Exception as exc:
        raise ValueError("无法打开 PDF 账单，文件可能损坏或不是有效的 PDF。") from exc
    try:
        if reader.is_encrypted:
            raise ValueError("PDF 已加密；请先用银行提供的解压码解出未加密的 PDF 再导入。")
        if mode == "layout":
            pages = [page.extract_text(extraction_mode="layout") or "" for page in reader.pages]
        elif mode == "plain":
            pages = [page.extract_text() or "" for page in reader.pages]
        else:
            raise ValueError("不支持的 PDF 文本提取模式。")
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("无法从 PDF 提取文字，请确认文件格式受支持。") from exc
    if not pages or not any(page.strip() for page in pages):
        raise ValueError("PDF 没有可提取的文字；暂不支持扫描图片版账单。")
    return pages


# ---- 中国农业银行：活期账户交易明细 -------------------------------------


def _parse_abc_debit_pages(pages: list[str]) -> list[dict]:
    whole = "\n".join(pages)
    account_match = re.search(r"账户\s*[：:]\s*(\d{4,})", whole)
    if not account_match:
        raise ValueError("未找到农行活期明细的账户信息。")
    account = f"农业银行储蓄卡({account_match.group(1)[-4:]})"
    raw_rows: list[dict] = []
    for page in pages:
        lines = [line.replace("\xa0", " ").replace("\u200b", "") for line in page.splitlines()]
        header = next((line for line in lines if all(label in line for label in _ABC_DEBIT_LABELS)), None)
        if header is None:
            continue
        starts = [header.find(label) for label in _ABC_DEBIT_LABELS]
        if any(start < 0 for start in starts) or starts != sorted(starts) or len(set(starts)) != len(starts):
            raise ValueError("农行活期明细表头格式异常，无法可靠解析。")
        ends = starts[1:] + [None]
        active: dict | None = None
        for raw in lines:
            if re.match(r"^\d{8}\s", raw):
                fields = {
                    label: _text(raw[start:end] if end is not None else raw[start:])
                    for label, start, end in zip(_ABC_DEBIT_LABELS, starts, ends)
                }
                if not re.fullmatch(r"[+-]\d+\.\d{2}", fields["交易金额"]):
                    raise ValueError("农行活期明细的交易金额格式异常，已停止导入。")
                _signed_cents(fields["交易金额"])
                if not re.fullmatch(r"\d+\.\d{2}", fields["本次余额"]):
                    raise ValueError("农行活期明细的余额格式异常，已停止导入。")
                fields["_row"] = len(raw_rows) + 1
                raw_rows.append(fields)
                active = fields
            elif active is not None and raw.strip():
                lead = len(raw) - len(raw.lstrip(" "))
                for index, key in ((5, "对手信息"), (8, "交易附言")):
                    if lead == starts[index]:
                        extension = raw[starts[index]:ends[index] if ends[index] is not None else len(raw)].strip()
                        if extension:
                            active[key] += extension
    if not raw_rows:
        raise ValueError("没有在农行活期明细中解析到交易记录。")
    return [_normalize_abc_debit(row, account) for row in raw_rows]


def _abc_debit_kind(summary: str, remark: str, counterparty: str, cents: int) -> str:
    """A conservative candidate direction. All rows still require review."""
    if cents == 0:
        return "不计收支"
    if summary == "约定还款":
        return "不计收支"
    if summary == "银证转账":
        return "不计收支"
    if summary == "代付" and "零钱提现" in remark:
        return "不计收支"
    if summary == "报销款":
        return "不计收支"
    if summary == "转支":
        return "不计收支"
    if summary in {"微信支付", "财付通"} and any(
        word in remark for word in ("微信转账", "微信零钱充值", "零钱充值账户", "微信红包", "QQ红包", "信用卡还款")
    ):
        return "不计收支"
    if summary == "支付宝" and any(word in remark for word in ("还款", "小荷包", "基金销售")):
        return "不计收支"
    if cents > 0:
        return "收入"
    return "支出"


def _normalize_abc_debit(row: dict, account: str) -> dict:
    cents = _signed_cents(row["交易金额"])
    summary = _text(row["交易摘要"])
    counterparty = _text(row["对手信息"])
    if counterparty == "--":
        counterparty = ""
    remark = _text(row["交易附言"])
    channel = _text(row["交易渠道"])
    log_id = _text(row["日 志 号"])
    date = _iso_date(row["交易日期"], ("%Y%m%d",), "交易日期")
    clock = _clock(row["交易时间"])
    kind = _abc_debit_kind(summary, remark, counterparty, cents)
    issues = ["银行交易明细未提供支出用途和消费分类，请核对实际用途、分类及资金性质。"]
    if summary == "利息税" and cents == 0:
        issues = ["原单金额为零（利息税），仅供核对，不可入账。"]
    elif summary == "结息" and cents > 0:
        issues = ["这是银行结息，请核对是否作为利息收入及对应分类。"]
    elif summary in {"约定还款", "银证转账", "代付", "转支"}:
        issues.append("该摘要可能是还款、证券划转或转账，请核对是否为不计收支的资金往来。")
    elif summary == "报销款":
        issues.append("报销款不是收入，请核对原垫付并作报销回款关联。")
    elif kind == "不计收支" and cents < 0:
        issues.append("摘要或附言显示可能是转账、充值、红包或还款；不要直接当作消费。")
    elif cents > 0:
        issues.append("入账款项请核对是工资、报销、借入、自有划转还是其他收入，勿直接当作收入。")
    if kind == "支出" and summary not in {"利息税"}:
        issues.append("若为转账、还款、理财或自有账户划转，请改按不计收支/相应关联处理。")
    product_parts = [summary]
    if remark:
        product_parts.append(f"附言：{remark}")
    if channel:
        product_parts.append(f"渠道：{channel}")
    product = _clip("；".join(part for part in product_parts if part), 300)
    party = _clip(counterparty or summary or "银行流水", 150)
    if kind == "支出":
        suggestion = f"银行支出候选 · {summary} · 待核对用途和分类"
    elif kind == "收入":
        suggestion = f"银行入账候选 · {summary} · 待核对是否为收入或往来款"
    else:
        suggestion = f"资金往来候选 · {summary} · 核对是否不计收支"
    trade = _digest_key("abc-debit", account, date, clock, summary, cents, row["本次余额"], log_id, counterparty, remark)
    return {
        "row_no": row["_row"],
        "at": f"{date} {clock}".strip(),
        "direction": kind,
        "amount_cents": abs(cents),
        "trade_no": trade,
        "summary": _clip(suggestion, 500),
        "raw": {
            "交易对方": party,
            "商品说明": product,
            "交易状态": "银行交易明细",
            "收/付款方式": account,
        },
        "issues": [_clip(item, 500) for item in issues][:30],
        "proposal": [],
    }


# ---- 招商银行：信用卡电子账单 -------------------------------------------

_CMB_CREDIT_SECTIONS = {"还款", "退款", "消费", "费用", "利息", "取现", "其他", "年费", "分期", "循环利息"}
_CMB_CREDIT_ROW = re.compile(
    r"^\s*(?:(\d{2}/\d{2})\s+)?(\d{2}/\d{2})\s+(.+?)\s+"
    r"(-?[\d,]+\.\d{2})\s+(\d{4})\s+(-?[\d,]+\.\d{2})(?:\((\w+)\))?\s*$"
)


def _month_day(mmdd: str, statement_year: int, statement_month: int) -> str:
    month_text, day_text = mmdd.split("/")
    month, day = int(month_text), int(day_text)
    year = statement_year - 1 if month > statement_month else statement_year
    try:
        return datetime(year, month, day).date().isoformat()
    except ValueError as exc:
        raise ValueError("信用卡账单的交易日期无效。") from exc


def _parse_cmb_credit_pages(pages: list[str]) -> list[dict]:
    whole = "\n".join(pages)
    match = re.search(r"账单日\s*(\d{4})年(\d{2})月(\d{2})日", whole.replace("\xa0", " "))
    if not match:
        raise ValueError("未找到招行信用卡账单的账单日。")
    statement_year, statement_month = int(match.group(1)), int(match.group(2))
    rows: list[dict] = []
    section = ""
    in_details = False
    for raw in whole.splitlines():
        line = raw.replace("\xa0", " ").strip()
        if "本期账务明细" in line:
            in_details = True
            continue
        if not in_details or not line:
            continue
        if line.startswith("本期应还金额"):
            break
        if line in _CMB_CREDIT_SECTIONS:
            section = line
            continue
        found = _CMB_CREDIT_ROW.match(raw)
        if not found:
            continue
        sold_mmdd, posted_mmdd, desc, rmb, card4, original, local_currency = found.groups()
        signed = _signed_cents(rmb)
        date = _month_day(sold_mmdd or posted_mmdd, statement_year, statement_month)
        desc = _text(desc)
        local_currency = (local_currency or "").upper()
        original_cents = _signed_cents(original)
        rows.append(
            {
                "_order": len(rows) + 1,
                "section": section,
                "date": date,
                "posted": posted_mmdd,
                "description": desc,
                "signed_cents": signed,
                "card4": card4,
                "original_cents": original_cents,
                "local_currency": local_currency,
            }
        )
    if not rows:
        raise ValueError("没有在招行信用卡账单中解析到交易记录。")
    occurrences: Counter = Counter()
    items = []
    for row in rows:
        items.append(_normalize_cmb_credit(row, occurrences))
    return items


def _normalize_cmb_credit(row: dict, occurrences: Counter) -> dict:
    cents = row["signed_cents"]
    amount = abs(cents)
    section = row["section"] or "其他"
    desc = row["description"]
    tail = row["card4"]
    local_currency = row["local_currency"]
    local_name = {"CN": "CNY", "": "CNY"}.get(local_currency, local_currency)
    foreign = bool(local_currency and local_currency not in {"CN", "CNY"})
    if cents == 0:
        kind = "不计收支"
    elif section in {"还款", "退款"}:
        kind = "不计收支"
    elif cents > 0:
        kind = "支出"
    else:
        kind = "收入"
    account = "" if tail == "0000" else f"招商银行信用卡({tail})"
    product = f"信用卡{section}；记账日 {row['posted']}；卡号后四位 {tail}"
    if foreign:
        product += f"；交易地金额 {abs(row['original_cents']) / 100:.2f} {local_name}"
    elif local_currency and local_currency != "CNY":
        product += f"；交易地金额 {abs(row['original_cents']) / 100:.2f} {local_name}"
    issues = ["银行信用卡对账单只列交易摘要，请核对实际商品、消费用途和分类。"]
    if section == "还款":
        issues.append("信用卡还款属于资金往来，不计收入/支出；请核对实际还款账户及是否已记账。")
    elif section == "退款":
        issues.append("退款应与原消费关联，不能直接作为普通收入或支出入账。")
    elif section in {"费用", "利息"}:
        issues.append("请核对费用/利息的实际用途及所属账户，并按对应支出分类处理。")
    elif foreign:
        issues.append("外币交易已按人民币入账金额记录，请核对原币金额和汇率。")
    if cents == 0:
        issues = ["原单金额为零，仅供核对，不可入账。"]
    if not account:
        issues.append("原表卡号后四位为 0000，无法确定实际卡片账户，需人工核对。")
    if kind == "支出":
        suggestion = f"信用卡支出候选 · {section} · 待核对用途和分类"
    elif kind == "收入":
        suggestion = f"信用卡入账候选 · {section} · 待核对实际性质"
    else:
        suggestion = f"信用卡{section} · 不计收支候选 · 请核对关联"
    base_key = _digest_key(
        "cmb-credit", tail, row["date"], row["posted"], section, desc, cents,
        row["original_cents"], local_currency,
    )
    occurrences[base_key] += 1
    trade = f"{base_key}#{occurrences[base_key]}"
    return {
        "row_no": row["_order"],
        "at": row["date"],
        "direction": kind,
        "amount_cents": amount,
        "trade_no": trade,
        "summary": _clip(suggestion, 500),
        "raw": {
            "交易对方": _clip(desc, 150),
            "商品说明": _clip(product, 300),
            "交易状态": "银行对账单",
            "收/付款方式": account,
        },
        "issues": [_clip(item, 500) for item in issues][:30],
        "proposal": [],
    }


# ---- 中国农业银行：信用卡电子对账单 -------------------------------------

_ABC_CREDIT_ROW = re.compile(
    r"^\s*(\d{6})\s+(\d{6})\s+(?:(\d{4})\s+)?(.+?)\s+"
    r"([+-]?[\d,]+\.\d{2})/([A-Z]{3})\s+([+-]?[\d,]+\.\d{2})/([A-Z]{3})\s*$"
)


def _parse_abc_credit_pages(pages: list[str]) -> list[dict]:
    whole = "\n".join(pages)
    match = re.search(r"农业银行信用卡对账单\s*(\d{4})年\s*(\d{2})\s*月", whole)
    if not match:
        raise ValueError("未找到农行信用卡对账单的账单月份。")
    title_year, title_month = int(match.group(1)), int(match.group(2))
    card_match = re.search(r"卡号\s+[0-9*]*(\d{4})", whole)
    if card_match:
        main_tail = card_match.group(1)
    else:
        any_card = re.search(r"\b\d{4,6}\*+(\d{4})\b", whole)
        main_tail = any_card.group(1) if any_card else ""
    rows: list[dict] = []
    section = ""
    in_details = False
    for raw in whole.splitlines():
        line = raw.replace("\xa0", " ").strip()
        if line == "交易明细":
            in_details = True
            continue
        if not in_details or not line:
            continue
        if line.startswith("温馨提示"):
            break
        marker = re.match(r"^●\s*(.+)$", line)
        if marker:
            section = _text(marker.group(1))
            continue
        found = _ABC_CREDIT_ROW.match(raw)
        if not found:
            continue
        sold_raw, posted_raw, row_tail, desc, trans_amt, trans_cur, settle_amt, settle_cur = found.groups()
        try:
            sold = datetime.strptime(sold_raw, "%y%m%d").date()
            posted = datetime.strptime(posted_raw, "%y%m%d").date()
        except ValueError as exc:
            raise ValueError("农行信用卡对账单的交易日期格式异常。") from exc
        settle_cents = _signed_cents(settle_amt)
        rows.append(
            {
                "_order": len(rows) + 1,
                "section": section,
                "date": sold.isoformat(),
                "posted": posted.isoformat(),
                "card4": row_tail or main_tail,
                "description": _text(desc),
                "settle_cents": settle_cents,
                "settle_currency": settle_cur,
                "trans_cents": _signed_cents(trans_amt),
                "trans_currency": trans_cur,
            }
        )
    if not rows:
        raise ValueError("没有在农行信用卡对账单中解析到交易记录。")
    occurrences: Counter = Counter()
    return [_normalize_abc_credit(row, occurrences) for row in rows]


def _normalize_abc_credit(row: dict, occurrences: Counter) -> dict:
    cents = row["settle_cents"]
    amount = abs(cents)
    section = row["section"] or "其他"
    desc = row["description"]
    tail = row["card4"]
    if cents == 0:
        kind = "不计收支"
    elif section in {"还款", "退款", "退货"}:
        kind = "不计收支"
    elif section == "消费":
        kind = "支出" if cents < 0 else "不计收支"
    elif cents < 0:
        kind = "支出"
    else:
        kind = "收入"
    account = f"农业银行信用卡({tail})" if tail else ""
    product = f"信用卡{section}；入账日 {row['posted']}；卡号后四位 {tail}"
    if row["trans_currency"] != row["settle_currency"] or row["trans_currency"] != "CNY":
        product += f"；交易金额 {abs(row['trans_cents']) / 100:.2f} {row['trans_currency']}"
    issues = ["银行信用卡对账单只列交易摘要，请核对实际商品、消费用途和分类。"]
    if section in {"还款", "退款", "退货"}:
        issues = ["这是信用卡还款或退款类记录，不应直接作为收入或普通支出；请核对实际性质及原单。"]
    elif kind == "支出":
        issues.append("消费金额为银行入账金额；请核对实际用途、分类，外币交易以人民币入账金额为准。")
    elif section == "消费" and cents > 0:
        issues.append("消费段落中的贷方金额可能是退款或返现，请核对原消费及是否已关联原单。")
    elif kind == "收入":
        issues.append("这是贷方入账，请核对是退款、还款、返现还是其他款项，勿直接当作收入。")
    if cents == 0:
        issues = ["原单金额为零，仅供核对，不可入账。"]
    if section == "还款":
        suggestion = "信用卡还款 · 不计收支候选 · 请核对关联"
    elif section in {"退款", "退货"}:
        suggestion = "信用卡退款 · 不计收支候选 · 请关联原单"
    elif section == "消费" and cents > 0:
        suggestion = "消费贷方金额 · 退款/返现候选 · 请核对原单"
    elif kind == "支出":
        suggestion = f"信用卡支出候选 · {section} · 待核对用途和分类"
    elif kind == "收入":
        suggestion = f"信用卡入账候选 · {section} · 待核对实际性质"
    else:
        suggestion = f"信用卡{section} · 待核对"
    base_key = _digest_key(
        "abc-credit", tail, row["date"], row["posted"], section, desc, cents,
        row["trans_cents"], row["trans_currency"], row["settle_currency"],
    )
    occurrences[base_key] += 1
    trade = f"{base_key}#{occurrences[base_key]}"
    return {
        "row_no": row["_order"],
        "at": row["date"],
        "direction": kind,
        "amount_cents": amount,
        "trade_no": trade,
        "summary": _clip(suggestion, 500),
        "raw": {
            "交易对方": _clip(desc, 150),
            "商品说明": _clip(product, 300),
            "交易状态": "银行对账单",
            "收/付款方式": account,
        },
        "issues": [_clip(item, 500) for item in issues][:30],
        "proposal": [],
    }


# ---- 招商银行：交易流水（借记账户） -------------------------------------

_CMB_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CMB_AMOUNT = re.compile(r"^-?[\d,]+\.\d{2}$")
_CMB_PAGE_NUMBER = re.compile(r"^\d+/\d+$")
_CMB_SKIP = {
    "Transaction Statement", "Name", "Account Type", "Account No", "Sub Branch",
    "Verification Code", "Date", "Currency", "Transaction", "Amount", "Balance",
    "Counter Party", "Transaction Type",
}
_CMB_HEADER_WORDS = (
    "记账日期", "货币", "交易金额", "联机余额", "交易摘要", "对手信息",
    "招商银行交易流水", "户  名", "账户类型", "申请时间", "账号", "开 户 行", "验 证 码",
)


def _cmb_plain_rows_from_lines(lines: list[str]) -> list[dict]:
    """Parse the value-per-line layout produced for CMB debit statements.

    CMB's PDF generator emits one cell per line in reading order. Some layout
    extractors instead keep a row on one line; both forms are accepted.
    """
    rows: list[dict] = []
    # Some extractors keep each table row on one line. Keep the original
    # spacing here, because two or more spaces delimit the summary/party cells.
    compact = re.compile(
        r"^\s*(\d{4}-\d{2}-\d{2})\s+([A-Z]{3})\s+(-?[\d,]+\.\d{2})\s+(-?[\d,]+\.\d{2})\s+(.+?)\s*$"
    )
    for raw in lines:
        line = raw.replace("\xa0", " ").strip()
        if _CMB_PAGE_NUMBER.match(line) or any(word in line for word in _CMB_HEADER_WORDS):
            continue
        found = compact.match(raw)
        if not found:
            continue
        date, currency, amount, balance, rest = found.groups()
        cells = re.split(r"\s{2,}", rest.strip(), maxsplit=1)
        summary = _text(cells[0])
        party = _text(cells[1]) if len(cells) > 1 else summary
        rows.append({"记账日期": date, "币种": currency, "交易金额": amount,
                     "联机余额": balance, "交易摘要": summary, "对手信息": party})
    # Some extractors emit one cell per line in reading order:
    # date, currency, amount, balance, summary, party lines...
    cleaned = []
    for original in lines:
        line = _text(original)
        if not line or _CMB_PAGE_NUMBER.match(line) or line in _CMB_SKIP:
            continue
        if any(word in line for word in _CMB_HEADER_WORDS):
            continue
        if _CMB_DATE.match(line) or re.fullmatch(r"[A-Z]{3}", line) or _CMB_AMOUNT.match(line):
            cleaned.append(line)
        elif cleaned:
            # Party names are free text; keep only after a complete numeric prefix.
            cleaned.append(line)
    i = 0
    while i < len(cleaned):
        if not _CMB_DATE.match(cleaned[i]):
            i += 1
            continue
        date = cleaned[i]
        if i + 3 >= len(cleaned) or not re.fullmatch(r"[A-Z]{3}", cleaned[i + 1]) \
                or not _CMB_AMOUNT.match(cleaned[i + 2]) or not _CMB_AMOUNT.match(cleaned[i + 3]):
            i += 1
            continue
        currency, amount, balance = cleaned[i + 1:i + 4]
        j = i + 4
        summary = ""
        if j < len(cleaned) and not _CMB_DATE.match(cleaned[j]):
            summary = cleaned[j]
            j += 1
        party_parts: list[str] = []
        while j < len(cleaned) and not _CMB_DATE.match(cleaned[j]):
            party_parts.append(cleaned[j])
            j += 1
        if not any((r["记账日期"], r["交易金额"], r["联机余额"]) == (date, amount, balance) for r in rows):
            rows.append({"记账日期": date, "币种": currency, "交易金额": amount, "联机余额": balance,
                         "交易摘要": summary, "对手信息": " ".join(party_parts).strip() or summary})
        i = j
    return rows


_CMB_PLAIN_ROW = re.compile(
    r"^(\d{4}-\d{2}-\d{2})\s+([A-Z]{3})\s+(-?[\d,]+\.\d{2})\s+(-?[\d,]+\.\d{2})\s+(.+)$"
)


def _cmb_plain_records(plain_pages: list[str]) -> list[dict]:
    """Read plain-mode lines, where a wrapped counterparty follows its date row."""
    records: list[dict] = []
    for page in plain_pages:
        cleaned: list[str] = []
        for raw in page.splitlines():
            line = _text(raw)
            if not line or _CMB_PAGE_NUMBER.match(line) or line in _CMB_SKIP:
                continue
            if any(word in line for word in _CMB_HEADER_WORDS):
                continue
            if line.startswith("Date ") or line.startswith("Transaction Statement"):
                continue
            cleaned.append(line)
        index = 0
        while index < len(cleaned):
            found = _CMB_PLAIN_ROW.match(cleaned[index])
            if not found:
                index += 1
                continue
            date, currency, amount, balance, rest = found.groups()
            follow: list[str] = []
            cursor = index + 1
            while cursor < len(cleaned) and not _CMB_PLAIN_ROW.match(cleaned[cursor]):
                if cleaned[cursor].startswith("温馨提示"):
                    # Footer notes may follow the last transaction on a page.
                    # Skip them and resume at the next page's transaction row.
                    cursor += 1
                    while cursor < len(cleaned) and not _CMB_PLAIN_ROW.match(cleaned[cursor]):
                        cursor += 1
                    break
                follow.append(cleaned[cursor])
                cursor += 1
            records.append({"记账日期": date, "币种": currency, "交易金额": amount,
                            "联机余额": balance, "剩余文本": rest, "续行": follow})
            index = cursor
    return records


def _join_cmb_party(tail: str, follow: list[str]) -> str:
    pieces = [tail] if tail else []
    pieces.extend(line for line in follow if not re.fullmatch(r"\d{6,}", line))
    out = ""
    for piece in pieces:
        piece = piece.strip()
        if not piece:
            continue
        if out and re.search(r"[A-Za-z0-9]$", out) and re.match(r"[A-Za-z0-9]", piece):
            out += " "
        out += piece
    # A numeric reference code may follow the party on the same plain-text line.
    out = re.sub(r"\s*\d{6,}$", "", out).strip()
    # pypdf sometimes inserts a space where a wrapped Chinese name continues on
    # the same line; Chinese names should not gain those artificial spaces.
    return re.sub(r"(?<=[\u3400-\u9fff（）])[ \t]+(?=[\u3400-\u9fff（）])", "", out)


def _cmb_debit_rows_with_cells(layout_pages: list[str], plain_pages: list[str]) -> list[dict]:
    layout_rows = _cmb_plain_rows_from_lines(
        [line for page in layout_pages for line in page.splitlines()]
    )
    plain_rows = _cmb_plain_records(plain_pages)
    if not layout_rows or len(layout_rows) != len(plain_rows):
        raise ValueError("招行交易流水的表格行无法可靠对齐，已停止导入。")
    rows: list[dict] = []
    for position, (layout_row, plain_row) in enumerate(zip(layout_rows, plain_rows), 1):
        key_a = (layout_row["记账日期"], layout_row["交易金额"], layout_row["联机余额"])
        key_b = (plain_row["记账日期"], plain_row["交易金额"], plain_row["联机余额"])
        summary = layout_row["交易摘要"]
        rest = plain_row["剩余文本"]
        if key_a != key_b or not summary or not rest.startswith(summary):
            raise ValueError("招行交易流水的日期、金额或摘要无法可靠对齐，已停止导入。")
        tail = rest[len(summary):].strip()
        rows.append({
            "记账日期": layout_row["记账日期"],
            "币种": layout_row["币种"],
            "交易金额": layout_row["交易金额"],
            "联机余额": layout_row["联机余额"],
            "交易摘要": summary,
            "对手信息": _join_cmb_party(tail, plain_row["续行"]),
            "行序": position,
        })
    return rows


def _parse_cmb_debit_pages(pages: list[str], plain_pages: list[str] | None = None) -> list[dict]:
    whole = "\n".join(pages)
    if plain_pages is not None:
        rows = _cmb_debit_rows_with_cells(pages, plain_pages)
    else:
        lines = [line for page in pages for line in page.splitlines()]
        rows = _cmb_plain_rows_from_lines(lines)
    if not rows:
        raise ValueError("没有在招行交易流水中解析到交易记录；当前仅支持文字可读的招行标准流水 PDF。")
    account_tail = ""
    m = re.search(r"(?:账号|一卡通|卡号|账\s*号)\s*[:：]?\s*([0-9*]+)", whole)
    if m:
        digits = re.sub(r"\D", "", m.group(1))
        account_tail = digits[-4:] if len(digits) >= 4 else ""
    account = f"招商银行储蓄卡({account_tail})" if account_tail else ""
    occurrences: Counter = Counter()
    return [_normalize_cmb_debit(row, account, occurrences, index) for index, row in enumerate(rows, 1)]


def _cmb_debit_kind(summary: str, party: str, cents: int) -> str:
    if cents == 0:
        return "不计收支"
    if summary in {"信用卡自动还款", "信用卡还款", "转账汇款", "约定还款", "银证转账", "转支", "代付", "柜台存现"}:
        return "不计收支"
    if "退款" in summary:
        return "不计收支"
    if summary in {"快捷支付", "银联快捷支付"}:
        if party in {"还款", "微信转账", "王晨佳"} or any(
            word in party for word in ("信贷业务待还款", "基金销售", "小金库", "小荷包")
        ):
            return "不计收支"
    return "支出" if cents < 0 else "收入"


def _normalize_cmb_debit(row: dict, account: str, occurrences: Counter, index: int) -> dict:
    date = _iso_date(row["记账日期"], ("%Y-%m-%d",), "记账日期")
    currency = row["币种"].upper()
    if currency != "CNY":
        raise ValueError("招行交易流水当前只支持人民币 CNY 账户。")
    cents = _signed_cents(row["交易金额"])
    amount = abs(cents)
    summary = _text(row["交易摘要"])
    party = _text(row["对手信息"]) or summary
    kind = _cmb_debit_kind(summary, party, cents)
    issues = ["银行交易明细未提供支出用途和消费分类，请核对实际用途、分类及资金性质。"]
    if cents == 0:
        issues = ["原单金额为零，仅供核对，不可入账。"]
    elif summary in {"账户结息", "结息"} and cents > 0:
        issues = ["这是银行结息，请核对是否作为利息收入及对应分类。"]
    elif kind == "不计收支" and "退款" in summary:
        issues.append("退款应核对并关联原消费或原转账，不应直接作为普通收入。")
    elif kind == "不计收支":
        issues.append("摘要或对手信息显示可能是还款、转账、充值、存现或投资理财，请核对实际性质，不要直接计入消费或收入。")
    elif kind == "支出":
        issues.append("快捷支付不等于最终消费，请核对实际用途和分类；若为转账、还款、投资或充值应改为不计收支。")
    elif kind == "收入":
        issues.append("入账款项请核对是工资、报销回款、借入、自有划转还是其他收入，勿直接当作收入。")
    if not account:
        issues.append("未从账单识别到实际招行账户尾号，请核对是否为招商银行储蓄卡账户。")
    suggestion = ("银行支出候选 · " if kind == "支出" else "银行入账候选 · " if kind == "收入" else "资金往来候选 · ") + summary + " · 待核对"
    base_key = _digest_key("cmb-debit", account, date, summary, cents, row["联机余额"], party, currency)
    occurrences[base_key] += 1
    trade = f"{base_key}#{occurrences[base_key]}"
    return {
        "row_no": index,
        "at": date,
        "direction": kind,
        "amount_cents": amount,
        "trade_no": trade,
        "summary": _clip(suggestion, 500),
        "raw": {
            "交易对方": _clip(party, 150),
            "商品说明": _clip(f"{summary}；余额 {row['联机余额']} {currency}", 300),
            "交易状态": "银行交易流水",
            "收/付款方式": account,
        },
        "issues": [_clip(item, 500) for item in issues][:30],
        "proposal": [],
    }


# ---- Dispatch ---------------------------------------------------------------


def read_bank_pdf(path: Path, limit: int) -> tuple[str, str, list[dict]]:
    """Detect a supported bank PDF and return source, file fingerprint and rows."""
    if type(limit) is not int or limit <= 0:
        raise ValueError("读取笔数须为正整数")
    file = Path(path)
    data = file.read_bytes()
    pages = _extract_pdf_pages(file)
    flattened = re.sub(r"\s+", "", "\n".join(pages))
    if "中国农业银行账户活期交易明细清单" in flattened:
        source, items = ABC_DEBIT_SOURCE, _parse_abc_debit_pages(pages)
    elif "农业银行信用卡对账单" in flattened:
        source, items = ABC_CREDIT_SOURCE, _parse_abc_credit_pages(pages)
    elif "招商银行信用卡对账单" in flattened or "CMBCreditCardStatement" in flattened:
        source, items = CMB_CREDIT_SOURCE, _parse_cmb_credit_pages(pages)
    elif "招商银行交易流水" in flattened or ("招商银行交易流水" in file.name and "信用卡" not in file.name):
        plain_pages = _extract_pdf_pages(file, mode="plain")
        source, items = CMB_DEBIT_SOURCE, _parse_cmb_debit_pages(pages, plain_pages)
    else:
        raise ValueError("未识别的银行 PDF 账单格式，支持农行活期明细、农行信用卡对账单、招行交易流水及招行信用卡对账单。")
    if not items:
        raise ValueError("没有在 PDF 中解析到交易记录。")
    return source, sha256(data).hexdigest(), items[:limit]
