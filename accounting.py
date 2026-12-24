"""Personal ledger validation and independent reconciliation in yuan."""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import re

TODAY = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
EMPTY = "—"
COMPANY = "公司代报销"
PURPOSES = (COMPANY, "个人日常支出", "家庭共同开支", "fucking money")
TRANSFERS = ("转账", "还款")
CREDITS = ("退款", "报销回款")
UNKNOWN_ACCOUNTS = {"", EMPTY, "-", "/", "?", "？", "未知", "不详", "未说明", "未说明账户", "待定", "待确认",
                    "待核实", "待补充", "待补充账户", "待核对", "微信", "微信支付", "支付宝", "支付宝支付", "银联", "云闪付"}
FIELDS = {
    "流水": "id 日期 时间 类型 金额 一级分类 二级分类 账户 项目 备注 不计预算".split(),
    "转账与还款": "id 日期 时间 类型 金额 转出账户 转入账户 备注".split(),
    "退款": "id 日期 时间 原单 金额 账户 备注".split(),
}
CATEGORIES = set("吃 出行 住 日用购物 健康 娱乐文化 人情往来 工作 金融费用 其他".split())
TYPES = {"支出": "流水", "收入": "流水", "转账": "转账与还款", "还款": "转账与还款",
         "退款": "退款", "报销回款": "退款"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def money(value):
    s = str(value)
    require(re.fullmatch(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?", s),
            f"金额需明确到分且为正数，收到 {s}")
    n = Decimal(s.replace(",", ""))
    require(n < Decimal("10000000000000000"), "金额超出范围")
    require(n > 0, "不记零元占位")
    return n


def fmt(n):
    return f"{n:,.2f}"


def account_name(value):
    """Use the same spelling for a card across exports, entries and balance anchors."""
    name = value.strip() if isinstance(value, str) else ""
    return re.sub(r"[（(](\d{4})[）)]$", r"(\1)", name)


def account_fields(row):
    return ("转出账户", "转入账户") if row.get("类型") in TRANSFERS else ("账户",)


def missing_details(row):
    missing = []
    if row.get("类型") == "支出" and row.get("支出用途") not in PURPOSES:
        missing.append("支出用途")
    for field in account_fields(row):
        value = account_name(row.get(field))
        if value in UNKNOWN_ACCOUNTS or re.search(r"\d(?:[ -]?\d){10,}", value):
            missing.append(field)
    if not missing and row.get("类型") in TRANSFERS and (
            account_name(row["转出账户"]) == account_name(row["转入账户"])):
        missing.extend(("转出账户", "转入账户"))
    return missing


def account_entries(row):
    """One signed movement per affected account, in yuan, from one transaction."""
    amount = money(row["金额"])
    if row["类型"] in TRANSFERS:
        yield row["转出账户"], -amount, row["转入账户"]
        yield row["转入账户"], amount, row["转出账户"]
    else:
        yield row["账户"], (-amount if row["类型"] == "支出" else amount), EMPTY


def row_fields(kind):
    fields = FIELDS[TYPES[kind]] + ["商户", "性质", "来源", "订单号"]
    if kind == "支出":
        fields.append("支出用途")
    return fields


def normalize(row):
    section = TYPES.get(row.get("类型"))
    require(section, "请明确类型，支持" + "、".join(TYPES))
    fields = row_fields(row["类型"])
    require(set(row) <= set(fields) | {"类型"}, f"未知或不适用的字段 {set(row) - set(fields)}")
    for name in account_fields(row):
        row[name] = account_name(row.get(name)) or EMPTY
    if section == "转账与还款" and row["转出账户"] != EMPTY:
        require(row["转出账户"] != row["转入账户"], "转入、转出账户相同")
    missing = missing_details(row)
    if missing:
        hints = []
        if "支出用途" in missing:
            hints.append("支出用途请选择" + "、".join(PURPOSES))
        if any(k in missing for k in account_fields(row)):
            hints.append("填写实际资金账户，银行卡用名称和尾号，勿填完整卡号或仅填支付平台")
        raise ValueError("请核对" + "、".join(missing) + "。" + "。".join(hints))
    for name in fields:
        value = row.get(name, "否" if name == "不计预算" else EMPTY)
        require(isinstance(value, (str, int, Decimal)) and not isinstance(value, bool), f"{name} 格式错误")
        s = str(value).strip()
        require(s and not re.search(r"[\r\n|<>]", s) and "![[" not in s and "![" not in s,
                f"{name} 需要单行纯文本，不得包含竖线或嵌入")
        row[name] = s
    require(date.fromisoformat(row["日期"]).isoformat() == row["日期"] <= TODAY, "请核对实际交易日期")
    require(row["时间"] == EMPTY or re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", row["时间"]), "时间格式应为 HH:mm")
    require(row["性质"] in (EMPTY, "刚性", "弹性", "一次性"), "支出性质错误")
    row["金额"] = fmt(money(row["金额"]))
    if section == "流水":
        require(row["一级分类"] != EMPTY, "缺少分类")
        require(row["类型"] != "支出" or row["一级分类"] in CATEGORIES, "请核对个人支出分类")
        require(row["不计预算"] in ("是", "否"), "不计预算需填是或否")
        if row.get("支出用途") == COMPANY:
            row["不计预算"] = "是"
    elif section == "退款":
        require(row["原单"] != EMPTY, f"{row['类型']}需要填写原单编号")


def possible_duplicates(row, rows):
    for key, other in rows.items():
        same_kind = row["类型"] == other["类型"] or {row["类型"], other["类型"]} == {"转账", "还款"}
        if key == row["id"] or not same_kind or row["金额"] != other["金额"]:
            continue
        gap = (date.fromisoformat(row["日期"]) - date.fromisoformat(other["日期"])).days
        if abs(gap) > 1:
            continue
        if row["类型"] in TRANSFERS:
            if all(row[k] == other[k] for k in ("转出账户", "转入账户")):
                yield key
            continue
        if row["类型"] in CREDITS:
            if row["原单"] == other["原单"]:
                yield key
            continue
        a, b = row["备注"], other["备注"]
        similar = EMPTY not in (a, b) and (a in b or b in a)
        similar |= row["商户"] != EMPTY and row["商户"] == other["商户"]
        same_time = row["时间"] != EMPTY and row["时间"] == other["时间"]
        if similar or (gap == 0 and (same_time or row.get("一级分类") == other.get("一级分类"))):
            yield key


def empty_month():
    return {"收入": Decimal(0), "净支出": Decimal(0), "收支笔数": 0, "结余": Decimal(0),
            "公司垫付": Decimal(0), "垫付退款": Decimal(0), "已报销": Decimal(0), "待报销": Decimal(0),
            "按分类": Counter(), "按项目": Counter(), "按用途": Counter(), "账户变动": Counter()}


def calculate(rows):
    refunds, reimbursements = Counter(), Counter()
    accounts = defaultdict(Counter)
    months = defaultdict(empty_month)
    for r in rows.values():
        month = r["日期"][:7]
        months[month]
        change = accounts[month]
        if r["类型"] in CREDITS:
            key = r["原单"]
            require(key in rows and rows[key]["类型"] == "支出", f"缺少{r['类型']}对应的原支出 {key}")
            require(r["日期"] >= rows[key]["日期"], f"{r['类型']}早于原支出 {key}")
            if r["类型"] == "报销回款":
                require(rows[key].get("支出用途") == COMPANY, f"报销回款只能关联公司代报销支出 {key}")
                reimbursements[key] += money(r["金额"])
            else:
                refunds[key] += money(r["金额"])
            require(refunds[key] + reimbursements[key] <= money(rows[key]["金额"]),
                    f"累计退款及报销回款超过 {key} 原金额")
        for name, movement, _ in account_entries(r):
            change[name] += movement
    for key, r in rows.items():
        if r["类型"] not in ("支出", "收入"):
            continue
        m = months[r["日期"][:7]]
        amount = money(r["金额"])
        net = amount - refunds[key]
        if r["类型"] == "支出" and r.get("支出用途") == COMPANY:
            m["公司垫付"] += amount
            m["垫付退款"] += refunds[key]
            m["已报销"] += reimbursements[key]
            m["待报销"] += net - reimbursements[key]
            m["按用途"][COMPANY] += net
            continue
        if not net:
            continue
        m["收支笔数"] += 1
        if r["类型"] == "收入":
            m["收入"] += net
        else:
            m["净支出"] += net
            purpose = r.get("支出用途")
            m["按用途"][purpose if purpose in PURPOSES else "待补充"] += net
            m["按分类"][r["一级分类"]] += net
            m["按项目"][r["项目"]] += net
    for month, m in months.items():
        require(sum(m["按分类"].values()) == sum(m["按项目"].values()) == m["净支出"]
                == sum(m["按用途"].values()) - m["按用途"][COMPANY], f"{month} 支出不平")
        m["结余"] = m["收入"] - m["净支出"]
        m["账户变动"] = accounts[month]
    require(sum(sum(c.values()) for c in accounts.values())
            == sum(m["结余"] - m["待报销"] for m in months.values()), "累计账户变动与结余、待报销款不平")
    return dict(sorted(months.items(), reverse=True))
