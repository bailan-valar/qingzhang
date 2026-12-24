"""纯函数生成 Obsidian 报表。输入中的金额以元为单位，计算使用 Decimal。"""

from collections import Counter, defaultdict
from decimal import Decimal

from accounting import COMPANY, CREDITS, EMPTY, PURPOSES, TRANSFERS, account_entries, missing_details

ZERO = Decimal(0)
COMPANY_NOTE = "按原单垫付日期汇总，已报销和待报销随回款更新。垫付、商户退款及报销回款均单列，个人收支和预算不受影响。"
HOME = "[[财务/记账/个人账本|个人账本]]"
PROJECTS = "[[财务/记账/专项账单/专项账单|专项账单]]"
ACCOUNTS = "[[财务/记账/账户管理|账户管理]]"
ANALYSIS = "[[财务/记账/消费分析|消费分析]]"
MONTHS = "[[财务/记账/月度账单/月度账单|全部月份]]"
YEARS = "[[财务/记账/年度报告/年度报告|历年报告]]"
ESCAPE = str.maketrans({c: f"&#{ord(c)};" for c in "&<>|[]\\*_#~" + chr(96)})


def _safe(value):
    """自由文本不能在报表中生成链接、嵌入或新的表格单元。"""
    return " ".join(str(value).splitlines()).translate(ESCAPE)


def _parts(row, *fields):
    values = (row.get(k) for k in fields)
    return " · ".join(dict.fromkeys(_safe(v) for v in values if v and v != EMPTY)) or EMPTY


def _source(row):
    source = row.get("来源")
    return _safe(source) if source and source != EMPTY else "手动记账"


def _amount(row):
    return Decimal(str(row["金额"]).replace(",", ""))


def _fmt(n):
    return f"{n:,.2f}"


def _month(m):
    return f"[[财务/记账/月度账单/{m}|{m}]]"


def _year(y):
    return f"[[财务/记账/年度报告/{y}|{y} 年报]]"


def _table(titles, rows, right=()):
    heads = titles.split()

    def line(values):
        return "| " + " | ".join(str(v).replace("|", r"\|") for v in values) + " |"

    align = [("---:" if i in right else "---") for i in range(len(heads))]
    return "\n".join([line(heads), line(align), *map(line, rows)])


def _summary(periods, months):
    totals = [sum((months.get(m, {}).get(k, 0) for m in periods), 0)
              for k in ("收入", "净支出", "结余", "收支笔数")]
    return _table("收入 个人净支出 结余 收支笔数", [[*map(_fmt, totals[:3]), totals[3]]], range(4))


def _company_summary(periods, months):
    gross, refunds, repaid, unpaid = [
        sum((months.get(m, {}).get(k, ZERO) for m in periods), ZERO)
        for k in ("公司垫付", "垫付退款", "已报销", "待报销")
    ]
    return _table("公司垫付 商户退款 净垫付 已报销 待报销", [
        list(map(_fmt, (gross, refunds, gross - refunds, repaid, unpaid)))
    ], range(5))


def _company_bills(advances, refunds, repayments, links):
    lines = []
    for r in advances:
        key = r["id"]
        net = _amount(r) - refunds[key]
        lines.append([_parts(r, "日期", "时间"), _parts(r, "商户", "备注"),
                      _parts(r, "一级分类", "二级分类", "性质"), _account(r["账户"]),
                      _fmt(_amount(r)), _fmt(refunds[key]), _fmt(repayments[key]), _fmt(net - repayments[key]),
                      _parts(r, "项目"), _source(r), key, "、".join(links[key]) or EMPTY])
    return _table("垫付时间 商户与备注 分类与性质 扣款账户 垫付 商户退款 已报销 待报销 项目 来源 原单编号 关联流水",
                  lines, (4, 5, 6, 7))


def _settlements(records, rows):
    return _table("日期与时间 原支出月 原单编号 原支出用途 金额 到账账户 商户与备注 来源 编号", [
        [_parts(r, "日期", "时间"), _month(rows[r["原单"]]["日期"][:7]), r["原单"],
         _purpose(rows[r["原单"]]), _fmt(_amount(r)), _account(r["账户"]),
         _parts(r, "商户", "备注"), _source(r), r["id"]] for r in records
    ], (4,))


def _trend(periods, months):
    return _table("月份 收入 个人净支出 结余 收支笔数", [
        [_month(m), *(_fmt(months.get(m, {}).get(k, 0)) for k in ("收入", "净支出", "结余")),
         months.get(m, {}).get("收支笔数", 0)] for m in periods
    ], (1, 2, 3, 4))


def _spending(periods, months, group):
    spending = Counter()
    for m in periods:
        spending.update(months.get(m, {}).get(group, {}))
    spending.pop(COMPANY, None)
    total = sum(spending.values(), ZERO)
    if group == "按用途":
        # Stable order makes it easy to compare the four purposes across months.
        labels = [*PURPOSES[1:], *sorted(spending.keys() - set(PURPOSES))]
        return _table("支出用途 个人净支出 占比", [
            [_safe(k), _fmt(spending[k]), f"{spending[k] / total:.1%}" if total else EMPTY]
            for k in labels
        ], (1, 2))
    if not total:
        return "这段时间暂无净支出。"
    return _table("分类 个人净支出 占比", [
        [_safe(k), _fmt(n), f"{n / total:.1%}"]
        for k, n in sorted(spending.items(), key=lambda x: (-x[1], x[0])) if n
    ], (1, 2))


def _purpose(row):
    if row["类型"] != "支出":
        return EMPTY
    return _safe(row["支出用途"]) if row.get("支出用途") in PURPOSES else "待补充"


def _account(name):
    return "待补充账户" if missing_details({"账户": name}) else _safe(name)


def _budget(m, budgets, bills, refunds):
    limit = budgets.get(m)
    if not limit:
        return ""
    used = sum((_amount(r) - refunds[r["id"]] for r in bills
                if r["类型"] == "支出" and r.get("不计预算") != "是"), ZERO)
    label = "剩余" if limit >= used else "超出"
    return f"月预算 **{_fmt(limit)}** 元，已用 {_fmt(used)} 元，{label} {_fmt(abs(limit - used))} 元。"


def _bills(bills, refunds, compact=False):
    if not bills:
        return "暂无收支记录。"
    if compact:
        return _table("日期 收支 支出用途 商户与备注 分类 净额 账户 来源", [
            [r["日期"], _label(r, refunds), _purpose(r), _parts(r, "商户", "备注"),
             _parts(r, "一级分类", "二级分类"), _fmt(_amount(r) - refunds[r["id"]]),
             _account(r["账户"]), _source(r)] for r in bills
        ], (5,))
    return _table("日期与时间 收支 支出用途 商户与备注 分类与性质 原额 已退 净额 账户 项目 来源 编号", [
        [_parts(r, "日期", "时间"), r["类型"], _purpose(r), _parts(r, "商户", "备注"),
         _parts(r, "一级分类", "二级分类", "性质"), _fmt(_amount(r)),
         _fmt(refunds[r["id"]]) if refunds[r["id"]] else EMPTY,
         _fmt(_amount(r) - refunds[r["id"]]), _account(r["账户"]), _parts(r, "项目"), _source(r), r["id"]]
        for r in bills
    ], (5, 6, 7))


def _label(row, refunds):
    refunded = refunds[row["id"]]
    if not refunded:
        return row["类型"]
    return "全额退款" if refunded == _amount(row) else "支出（部分退款）"


def _account_table(periods, names, months, balances):
    if not names:
        return "有账户收付或录入基准余额后，这里会显示账户明细。"
    current = periods[0]
    lines = []
    for name in sorted(names, key=lambda x: (x == EMPTY, x)):
        label = _account(name)
        delta = months.get(current, {}).get("账户变动", {}).get(name, ZERO)
        total = sum((months.get(m, {}).get("账户变动", {}).get(name, ZERO) for m in periods), ZERO)
        anchor = balances.get(name)
        amounts = [anchor[0], _fmt(anchor[1]), _fmt(anchor[2])] if anchor else [EMPTY] * 3
        lines.append([label, _fmt(delta), _fmt(total), *amounts])
    return _table(f"账户 {current}净变动 累计净变动 基准日 基准余额 当前余额", lines, (1, 2, 4, 5))


def _movements(entries):
    """Show actual cash movement on each posting date, including both transfer legs."""
    totals = []
    for name, lines in sorted(entries.items()):
        inflow = sum((n for _, n, _ in lines if n > 0), ZERO)
        outflow = sum((-n for _, n, _ in lines if n < 0), ZERO)
        totals.append([_account(name), _fmt(inflow), _fmt(outflow), _fmt(inflow - outflow)])
    return totals


def _account_details(entries, rows):
    parts = ["## 逐笔对账",
             "正数是流入，负数是流出。同一笔转账或还款在两个账户下各显示一次，用同一编号核对。"]
    for name, lines in sorted(entries.items()):
        parts.append(f"### {_account(name)}")
        parts.append(_table("日期与时间 类型 变动 对方账户 支出用途 商户与备注 来源 编号", [
            [_parts(r, "日期", "时间"), r["类型"], f"{delta:+,.2f}", _account(other) if r["类型"] in TRANSFERS else EMPTY,
             _purpose(rows[r["原单"]] if r["类型"] in CREDITS else r),
             _parts(r, "商户", "备注"), _source(r), r["id"]]
            for r, delta, other in lines
        ], (2,)))
    return "\n\n".join(parts)


def _projects(grouped, refunds, repayments):
    if not grouped:
        return "暂无专项记录。记账时告诉我这笔钱属于哪个项目，就可以在这里查看合计。"
    lines = []
    for name, bills in sorted(grouped.items()):
        income, spending, periods = ZERO, Counter(), set()
        company = unpaid = ZERO
        for r in bills:
            periods.add(r["日期"][:7])
            if r["类型"] == "收入":
                income += _amount(r)
            elif r.get("支出用途") == COMPANY:
                net = _amount(r) - refunds[r["id"]]
                company += net
                unpaid += net - repayments[r["id"]]
            else:
                spending[r["一级分类"]] += _amount(r) - refunds[r["id"]]
        detail = " · ".join(f"{_safe(k)} {_fmt(n)}" for k, n in spending.most_common() if n)
        links = " · ".join(map(_month, sorted(periods, reverse=True)))
        lines.append([_safe(name), _fmt(income), _fmt(sum(spending.values())), detail or EMPTY,
                      _fmt(company), _fmt(unpaid), links])
    return _table("项目 收入 个人净支出 个人支出分类 公司净垫付 待报销 月度明细", lines, (1, 2, 4, 5))


def render(rows, months, today, budgets, balances) -> dict[str, str]:
    """Return complete notes keyed by vault paths relative to 财务/记账."""
    docs = {}
    current = today[:7]
    ordered = sorted(rows.values(), key=lambda r: (
        r["日期"], "" if r["时间"] == EMPTY else r["时间"], r["id"].split("-")[-1].zfill(12)
    ), reverse=True)
    credits = {kind: Counter() for kind in CREDITS}
    refunds, repayments = credits["退款"], credits["报销回款"]
    receipts = {kind: defaultdict(list) for kind in CREDITS}
    bills, transfers, advances, projects, links = (defaultdict(list) for _ in range(5))
    entries = defaultdict(lambda: defaultdict(list))
    missing = defaultdict(list)
    recent = []
    for r in ordered:
        m = r["日期"][:7]
        if fields := missing_details(r):
            missing[m].append([r["id"], r["日期"], r["类型"], "、".join(fields)])
        for account, delta, other in account_entries(r):
            entries[m][account].append((r, delta, other))
        if r["类型"] in CREDITS:
            credits[r["类型"]][r["原单"]] += _amount(r)
            receipts[r["类型"]][m].append(r)
            links[r["原单"]].append(f'{r["类型"]} {r["id"]}')
        elif r["类型"] in TRANSFERS:
            transfers[m].append(r)
        else:
            if r.get("项目") and r["项目"] != EMPTY:
                projects[r["项目"]].append(r)
            if r.get("支出用途") == COMPANY:
                advances[m].append(r)
            else:
                bills[m].append(r)
                if len(recent) < 6:
                    recent.append(r)

    periods = sorted({current, *months, *budgets, *entries}, reverse=True)
    years = sorted({m[:4] for m in periods}, reverse=True)
    outstanding = [r for group in advances.values() for r in group
                   if _amount(r) > refunds[r["id"]] + repayments[r["id"]]]
    movements = {m: _movements(group) for m, group in entries.items()}
    by_month = [[f"[[财务/记账/月度账单/{m}#逐笔对账|{m}]]", *values]
                for m in periods for values in movements.get(m, [])]
    incomplete = " · ".join(f"{_month(m)} {len(items)} 笔" for m, items in missing.items())

    def page(path, title, links, *sections):
        meta = f"---\ntags: [财务, 记账, 个人账本]\nstorage: SQLite\nupdated: {today}\n---"
        header = [meta, f"# {title}", " · ".join(links)]
        info = "> 金额单位为元。报表由 SQLite 生成，请在对话中更正账单，勿手动修改报表。"
        docs[f"{path}.md"] = "\n\n".join([*header, *(s for s in sections if s), info]) + "\n"

    page("个人账本", "个人账本", [_month(current), _year(current[:4]), ACCOUNTS, ANALYSIS, PROJECTS],
         f"## {current} 收支", _summary([current], months), _budget(current, budgets, bills[current], refunds),
         f"**历史流水待补充**　{incomplete}。点开对应月份查看缺少的字段。" if incomplete else "",
         "## 公司代报销 · 全部月份", _company_summary(periods, months),
         "在[[财务/记账/消费分析#待报销明细|待报销明细]]查看尚未收回的垫款。" if outstanding else "",
         "## 最近个人收支", _bills(recent, refunds, compact=True) if rows else
         "还没有记录。记支出时，告诉我买了什么、花了多少钱、属于哪种用途和从哪个账户扣款。",
         "此处最多显示六笔个人收支净额。点开月份查看垫付、回款、转账、还款、退款和逐笔对账。" if rows else "",
         "## 月度汇总\n\n" + _trend(periods[:12], months) if rows or len(periods) > 1 else "",
         f"{MONTHS} · {YEARS}",
         "## 记账约定",
         "每笔流水保留编号、日期、类型、金额、实际账户和来源。已知的时间、交易对方和具体事项一并记录。"
         "支出另记消费分类和用途。每笔选一种用途，涉及多种用途时按核实后的金额拆分。",
         _table("支出用途 如何判断 示例", [
             [COMPANY, "本人先付、由公司报销的费用", "出差垫付的车费"],
             ["个人日常支出", "自己承担的日常生活费用", "个人通勤车费"],
             ["家庭共同开支", "用于家庭共同生活的费用", "全家出行的车费"],
             ["fucking money", "自己指定的娱乐消费", "自己归入娱乐开销的演出往返车费"],
         ]),
         "同样是车费，分类都可以是「出行」。用途取决于这趟行程的目的，不能仅凭商户或支付方式推定。",
         "- **公司代报销** 保留实际扣款，单列垫付。报销回款关联原单，记入到账账户。待报销金额等于垫付减去商户退款和已报销款。垫付和回款不计个人收支和预算。\n"
         "- **账户** 支出记实际扣款账户，收入、退款和报销回款记实际到账账户。例如通过微信刷银行卡，扣款账户填该银行卡。同一账户沿用同一名称，银行卡用名称和尾号区分。\n"
         "- **转账与还款** 自有账户互转、提现、还信用卡或花呗，逐笔记录两个不同的账户。一个编号对应转出扣款和转入到账，不计收支。利息和手续费另记支出。转给他人的款项保留对方和事由，按实际用途核对。\n"
         "- **退款** 关联原单，冲减原消费月的个人支出或公司垫付。全额退款不计收支笔数，账户按实际到账日变动。\n"
         "- **来源** 微信导入、支付宝导入或手动记账。来源与实际账户分开记录。文件先进入[[财务/导入记录库/导入记录库|导入记录库]]，审核通过再入账。\n"
         "- **核对** 口述未说明日期时按北京时间当天记。缺少必填的用途或账户、金额不明或疑似重复时，核实后再记。结余等于收入减个人净支出。")
    page("消费分析", "消费分析", [HOME, PROJECTS, *map(_year, years)],
         "支出占比按个人净支出计算。公司代报销在下方单列。",
         f"## {current} 个人支出用途", _spending([current], months, "按用途"),
         f"## {current} 个人支出分类", _spending([current], months, "按分类"),
         "## 全部月份 · 个人支出用途", _spending(periods, months, "按用途"),
         "## 全部月份 · 个人支出分类", _spending(periods, months, "按分类"),
         "## 公司代报销", COMPANY_NOTE,
         f"### {current} 垫付", _company_summary([current], months),
         "### 全部月份", _company_summary(periods, months),
         "## 待报销明细", _company_bills(outstanding, refunds, repayments, links) if outstanding else "暂无待报销款项。")
    names = set(balances)
    for group in months.values():
        names.update(group.get("账户变动", {}))
    page("账户管理", "账户管理", [HOME, _month(current)],
         _account_table([current, *(m for m in periods if m != current)], names, months, balances),
         "当前余额从基准日的日终余额起算，只累加之后的账户变动。未盘点的账户留空。",
         "## 每月对账",
         "按实际收付日期核算，包含转账、还款、退款、公司垫付和报销回款。点开月份，按账户和流水编号逐笔核对。",
         _table("月份 账户 流入 流出 净变动", by_month, (2, 3, 4)) if by_month else "暂无账户变动。")
    page("专项账单/专项账单", "专项账单", [HOME, ANALYSIS], _projects(projects, refunds, repayments))
    page("月度账单/月度账单", "月度账单", [HOME, YEARS, ANALYSIS],
         "点击月份查看逐笔明细和账户变动。", _trend(periods, months))
    annual = []
    for year in years:
        selected = [m for m in periods if m.startswith(year)]
        totals = [sum(months.get(m, {}).get(k, 0) for m in selected) for k in ("收入", "净支出", "结余")]
        annual.append([_year(year), *map(_fmt, totals)])
    page("年度报告/年度报告", "年度报告", [HOME, MONTHS, ANALYSIS],
         _table("年份 收入 个人净支出 结余", annual, (1, 2, 3)))

    for year in years:
        selected = [m for m in periods if m.startswith(year)]
        received = sum((_amount(r) for m in selected for r in receipts["报销回款"].get(m, [])), ZERO)
        page(f"年度报告/{year}", f"{year} 年度报告", [HOME, YEARS, ANALYSIS, PROJECTS],
             _summary(selected, months), "## 逐月收支", _trend(selected, months),
             "## 个人支出用途", _spending(selected, months, "按用途"),
             "## 个人支出分类", _spending(selected, months, "按分类"),
             "## 公司代报销", COMPANY_NOTE, _company_summary(selected, months),
             f"按到账日统计，{year} 年实际收到报销款 **{_fmt(received)} 元**。" if received else "")
    for m in periods:
        parts = [_summary([m], months), _budget(m, budgets, bills[m], refunds)]
        if m in missing:
            parts.extend(["## 历史流水待补充", _table("编号 日期 类型 需补充或核实", missing[m])])
        parts.extend(["## 个人支出用途", _spending([m], months, "按用途"), "## 个人收支流水", _bills(bills[m], refunds)])
        if any(r["类型"] == "支出" for r in bills[m]):
            parts.extend(["## 个人支出分类", _spending([m], months, "按分类")])
        parts.extend(["## 公司代报销", COMPANY_NOTE, _company_summary([m], months)])
        if advances[m]:
            parts.extend(["### 本月垫付明细", _company_bills(advances[m], refunds, repayments, links)])
        if paid := receipts["报销回款"][m]:
            received = sum((_amount(r) for r in paid), ZERO)
            parts.extend([f"### 本月报销回款 · 实际到账 {_fmt(received)} 元", _settlements(paid, rows)])
        if transfers[m]:
            parts.extend(["## 转账与还款", _table("日期与时间 类型 转出账户 转入账户 金额 商户与备注 来源 编号", [
                [_parts(r, "日期", "时间"), r["类型"], _account(r["转出账户"]), _account(r["转入账户"]),
                 _fmt(_amount(r)), _parts(r, "商户", "备注"), _source(r), r["id"]] for r in transfers[m]
            ], (4,))])
        if receipts["退款"][m]:
            parts.extend(["## 退款到账", _settlements(receipts["退款"][m], rows)])
        if m in movements:
            parts.extend(["## 账户变动", _table("账户 流入 流出 净变动", movements[m], (1, 2, 3)),
                          _account_details(entries[m], rows)])
        page(f"月度账单/{m}", f"{m} 月度账单", [HOME, MONTHS, _year(m[:4]), ACCOUNTS, PROJECTS], *parts)
    return docs
