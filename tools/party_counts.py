"""Read-only frequencies in already sampled exports. No raw rows leave this module."""
import _bootstrap  # noqa: F401
from collections import Counter, defaultdict
import csv
from io import BytesIO, StringIO
from pathlib import Path, PureWindowsPath
import re

import ledger
from accounting import require
from alipay_reader import ALIASES, REQUIRED
from sources import ALIPAY, WECHAT, canonical
from wechat_reader import HEADERS


_SUCCESS = {"交易成功", "支付成功", "对方已收钱", "已存入零钱", "已转账", "已到账", "已收钱",
            "提现已到账", "充值完成", "还款成功", "提现成功", "代付成功", "解冻成功", "芝麻免押下单成功"}
_UNKNOWN = {"", "未知", "待确认", "未提供", "未命名", "无", "其他", "个人", "对方", "发出群红包",
            "发出红包", "n/a", "null", "none"}
_MASK = re.compile(r"[a-z0-9_.+-]+@[a-z0-9_.-]+|wxid_[a-z0-9_-]+|\d(?:[ \-]?\d){7,}", re.I)


def _verified(source, names, digest):
    """Only the original basename and a same-stem Downloads subfolder are allowed."""
    suffix = {WECHAT: ".xlsx", ALIPAY: ".csv"}.get(source)
    base = Path.home() / "Downloads"
    for name in names:
        p = PureWindowsPath(name)
        if (not suffix or p.name != name or p.suffix.lower() != suffix or p.is_reserved()
                or not p.stem.strip(" .") or re.search(r'[:*?"<>|\x00-\x1f]', name)):
            continue
        for folder in (base, base / p.stem):
            path = folder / name
            try:
                if path.resolve(strict=True) != path or not path.is_file():
                    continue
                data = path.read_bytes()
            except (OSError, RuntimeError):
                continue
            if ledger.digest(data) == digest:
                return data
    return None


def _numbered_rows(source, data):
    """Keep physical row numbers and original Excel types for selected-row imports."""
    if source == WECHAT:
        from openpyxl import load_workbook
        book = load_workbook(BytesIO(data), read_only=True, data_only=False, keep_links=False)
        try:
            sheet = book.worksheets[0]
            rows = enumerate(sheet.iter_rows(max_col=len(HEADERS)), 1)
            for _, row in rows:
                if tuple(str(c.value).strip() for c in row) == HEADERS:
                    break
            else:
                raise ValueError("表头不符")
            for n, row in rows:
                if any(c.value not in (None, "") for c in row):
                    require(all(c.data_type not in ("f", "e") for c in row),
                            f"第 {n} 行含公式或错误值，请单独核对")
                    yield n, sheet.title, dict(zip(HEADERS,(c.value for c in row)))
        finally:
            book.close()
        return
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("gb18030")
    rows = csv.reader(StringIO(text, newline=""))
    for row in rows:
        keys = [ALIASES.get(c.strip(), c.strip()) for c in row]
        if REQUIRED.issubset(keys):
            break
    else:
        raise ValueError("表头不符")
    while True:
        n = rows.line_num + 1
        row = next(rows, None)
        if row is None:
            break
        if not any(c.strip() for c in row):
            continue
        if row[0].strip().startswith("-----") and not any(c.strip() for c in row[1:]):
            break
        require(not any(c.strip() for c in row[len(keys):]), f"第 {n} 行列数异常，请单独核对")
        row += [""] * (len(keys) - len(row))
        yield n, "CSV", dict(zip(keys, (c.strip() for c in row)))


def _plain(row):
    return {k:str(v).strip() if v is not None else "" for k,v in row.items()}


def _name(row):
    name = row.get("交易对方", "")
    if name.lower() in _UNKNOWN:
        return ""
    for field in ("交易单号", "交易订单号", "商户单号", "商家订单号", "对方账号", "对方账户"):
        code = row.get(field, "")
        if code and len(code) > 4 and code in name:
            name = name.replace(code, "****")
    name = _MASK.sub("****", name)
    if not re.search(r"[^\W_]", name):
        return ""
    return name


def _scan(source, data):
    counts = Counter()
    groups = defaultdict(Counter)
    for _, _, values in _numbered_rows(source, data):
        row = _plain(values)
        amount = row.get("金额", row.get("金额(元)", "")).lstrip("¥￥").replace(",", "").strip()
        zero = bool(re.fullmatch(r"0+(?:\.0+)?", amount))
        counts["total"] += 1
        counts["zero"] += zero
        # Some refunds omit account fields. A masked name stays hidden on all matching rows.
        raw = row.get("交易对方","")
        tally = groups[source, raw]
        name = _name(row)
        if name != raw:
            tally["隐藏名称", name] += 1
        direction = row.get("收/支")
        tally[direction if direction in ("支出","收入") else "其他"] += 1
        tally["笔数"] += 1
        status = row.get("交易状态") or row.get("当前状态")
        kind = row.get("交易类型") or row.get("交易分类", "")
        if zero or status not in _SUCCESS or re.search("退款|退还|退回|冲正|撤销", kind):
            tally["异常"] += 1
    require(counts["total"], "无交易明细")
    return counts, groups


def handle(book, req):
    """Scope resolution belongs to plugin_bridge. Only catalog metadata selects files."""
    require(set(req) <= {"op", "scope", "batch"} and req.get("scope") in ("test", "live"),
            "请只指定账本和导入批次")
    batch = req.get("batch")
    require(batch is None or isinstance(batch, str), "批次格式不正确")
    files = defaultdict(dict)
    with ledger.connect(book.catalog) as db:
        for key, label, filename, fingerprint in db.execute(
                "SELECT id,source,filename,fingerprint FROM batches ORDER BY rowid DESC"):
            if not batch or batch == key:
                files[canonical(label),fingerprint][filename] = None
    require(not batch or files, "找不到对应批次")
    warnings, totals, groups, sources = [], Counter(), defaultdict(Counter), Counter()
    for (source, fingerprint), names in files.items():
        data = _verified(source, names, fingerprint)
        if data is None:
            warnings.append("未找到与批次指纹一致的原文件，请检查下载目录或同名子目录。")
            continue
        try:
            counts, found = _scan(source, data)
        except Exception:
            # Treat a workbook as a unit. Parser errors can contain sensitive cell values.
            warnings.append(f"{source}有一份文件格式无法解析，已跳过整份文件。")
            continue
        totals["files"] += 1
        sources[source] += 1
        totals.update(counts)
        for key, group in found.items():
            groups[key].update(group)
    if any(n > 1 for n in sources.values()):
        warnings.append("同一来源有多份文件，完全相同的文件只统计一次，日期重叠的不同文件可能包含同一笔。")
    output = []
    for (source, raw), counts in groups.items():
        labels = [key[1] for key in counts if isinstance(key, tuple)]
        name = raw if not labels else labels[0] if len(labels)==1 else ""
        if not name:
            totals["unknown"] += counts["笔数"]
            continue
        output.append({"来源":source, "交易对方":name, "遮掩":bool(re.search(r"[*＊•●…]", name)),
                       **{field:counts[field] for field in ("笔数", "支出", "收入", "其他", "异常")}})
    output.sort(key=lambda g: (-g["笔数"], g["来源"], g["交易对方"]))
    return {"ok":True, **{key:totals[key] for key in ("files","total","unknown","zero")},
            "groups":output, "warnings":warnings}
