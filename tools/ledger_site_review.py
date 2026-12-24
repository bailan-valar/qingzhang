"""Read the dialogue review sheet and keep Site opinions in a separate Markdown table."""
import _bootstrap  # noqa: F401

from datetime import date
from pathlib import Path
import re
from threading import Lock

import ledger
from accounting import PURPOSES


_LOCK = Lock()
_START = "<!-- ledger-site-review:start v1 -->"
_END = "<!-- ledger-site-review:end -->"
_HEADER = """## 站点核对意见

以下仅为核对意见，未入账。原有对话答复和分类草稿保留在上方，定稿后再统一处理。

| 审核编号 | 批次 | 原表行 | 日期 | 金额 | 状态 | 用途 | 分类 | 备注 |
| ---: | --- | ---: | --- | ---: | --- | --- | --- | --- |"""
_ROW = re.compile(
    r"> - \*\*([1-9]\d*) 号\*\*　(\d\d-\d\d) \d\d:\d\d(?::\d\d)?　"
    r"(?:支出|收入|不计收支) ¥((?:[1-9]\d{0,2}(?:,\d{3})+|\d+)\.\d\d)　"
    r".+　(ALI-\d+)　原表 ([1-9]\d*) 行[ \t]*"
)
_DETAIL = re.compile(r">   (已答|初判|已有草稿|已排除) · (.+)")
_CONFLICT = "核对单已变化，请刷新后重新核对。"
_DAMAGED = "站点意见区块已变动，请检查原文件，未覆盖任何内容。"
_STATES = ("已核对", "待查", "已标记")


def _check(valid, message):
    if not valid:
        raise ValueError(message)


def _notes(original):
    text = original.replace("\r\n", "\n")
    head, heading, rest = text.partition("\n## 全量分类\n")
    full, footer, tail = rest.partition("\n## 定稿前检查")
    year = re.search(r"^\*\*(\d{4}) 年 ", head, re.M)
    _check(heading and footer and year and head.startswith("# 支付宝对话核对单\n"),
           "未识别支付宝核对单，无法加载核对意见。")
    topics = dict(re.findall(r"^### 疑点 (\d+) (.+)$", head, re.M))
    held = set(re.findall(r"^\*\*(\d+) 号暂跳过\*\*", head, re.M))
    for pending in re.findall(r"另有 \d+ 笔暂跳过，([^。\n]*)", head):
        held.update(re.findall(r"(\d+) 号", pending))

    notes, seen = {}, set()
    lines = full.splitlines()
    for i, line in enumerate(lines):
        if not line.startswith("> -"):
            continue
        match = _ROW.fullmatch(line)
        detail = _DETAIL.fullmatch(lines[i+1]) if i+1 < len(lines) else None
        _check(match and detail, "核对单明细格式不完整，请检查原文件。")
        key, md, amount, batch, row = match.groups()
        _check(key not in notes and (batch, row) not in seen, "发现重复审核编号或批次行，请先核对。")
        seen.add((batch, row))
        stage, content = detail.groups()
        summary, _, advice = content.partition(" · 复核建议")
        group = re.search(r" · 疑点 (\d+)\s*$", summary)
        group_id = group[1] if group else ""
        if group:
            summary = summary[:group.start()]
        notes[key] = {
            "batch": batch, "row": int(row), "date": date.fromisoformat(f"{year[1]}-{md}").isoformat(),
            "amount": int(amount.replace(",", "").replace(".", "")), "stage": stage,
            "group": group_id, "topic": topics.get(group_id, "").strip(),
            "summary": summary.strip(), "advice": advice.strip(),
            "held": stage == "初判" and (key in held or "跳过" in summary or "已询问，暂无印象" in summary),
            "edit": None,
        }
    size = re.search(r"完整原表共 ([\d,]+) 条", head)
    _check(notes and (not size or int(size[1].replace(",", "")) == len(notes)),
           "全量分类条数与核对单不符，请先检查。")
    active = re.search(r"^\*\*状态\*\*\s+核对中，未定稿", head, re.M)
    finalized = re.search(r"^\*\*定稿确认\*\*\s*(?!\s|待用户确认)\S", tail, re.M)
    warning = "" if active and not finalized else "核对单不在未定稿状态，当前只读。"
    return notes, warning


def _clean(value, limit):
    _check(isinstance(value, str) and len(value) <= limit, f"内容必须是 {limit} 字以内的文字。")
    value = value.replace("\r\n", "\n").strip()
    _check(not re.search(r"[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff<>]"
                         r"|(?:javascript|data|obsidian)\s*:|!\[|\[\[|\]\(", value, re.I),
           "核对意见仅支持纯文本，请移除链接、标签或控制字符。")
    _check(not re.search(r"\d(?:[ -]?\d){10,}", value), "请勿填写完整卡号、单号或手机号。")
    return value


def _opinion(change):
    status, purpose = change["status"], change.get("purpose", "")
    _check(status in _STATES and (purpose == "" or purpose in PURPOSES), "请检查核对状态和支出用途。")
    return {"status": status, "purpose": purpose, "category": _clean(change.get("category", ""), 80),
            "note": _clean(change.get("note", ""), 500)}


def _escape(value):
    # Keep pipes and Markdown punctuation inside a cell, including when rendered by Obsidian.
    return re.sub(r"[&|\\`*_~\[\]#%$\n]", lambda m: f"&#{ord(m[0])};", value)


def _unescape(cell):
    return re.sub(r"&#(\d{1,3});", lambda m: chr(int(m[1])), cell)


def _identity(key, item):
    amount = item["amount"]
    return [key, item["batch"], str(item["row"]), item["date"], f"¥{amount//100}.{amount%100:02d}"]


def _table(notes, newline):
    rows = []
    for key, item in sorted(notes.items(), key=lambda pair: int(pair[0])):
        if item["edit"]:
            cells = _identity(key, item) + [_escape(item["edit"][k])
                                           for k in ("status", "purpose", "category", "note")]
            rows.append("| " + " | ".join(cells) + " |")
    if not rows:
        return ""
    block = "\n".join(["", "", _START, _HEADER, *rows, _END, ""])
    return block.replace("\n", newline)


def _parse(data):
    text = data.decode("utf-8-sig")
    newline = "\r\n" if "\r\n" in text else "\n"
    before, marker, section = text.partition(newline * 2 + _START + newline)
    section, end, after = section.partition(newline + _END + newline)
    _check(bool(marker) == bool(end) and "ledger-site-review:" not in before + section + after, _DAMAGED)
    notes, warning = _notes(before + after)
    if marker:
        for line in section.split(newline)[len(_HEADER.splitlines()):]:
            cells = line[2:-2].split(" | ")
            key = cells[0]
            _check(len(cells) == 9 and key in notes and notes[key]["edit"] is None
                   and cells[:5] == _identity(key, notes[key]), _DAMAGED)
            edit = dict(zip(("status", "purpose", "category", "note"), map(_unescape, cells[5:])))
            notes[key]["edit"] = _opinion(edit)
        # Never silently replace edits or free text added to our table in Obsidian.
        _check(text == before + _table(notes, newline) + after, _DAMAGED)
    result = {"version": ledger.digest(data), "notes": notes, "warning": warning}
    return result, before, after, newline


def read_review(path: Path) -> dict:
    try:
        return _parse(path.read_bytes())[0]
    except OSError:
        warning = "未能读取支付宝对话核对单，请检查本机文件。"
    except (ValueError, UnicodeError):
        warning = "核对单格式或站点意见区块已变化，请检查原文件。"
    return {"version": "", "notes": {}, "warning": warning}


def save_review(path: Path, version: str, changes: list) -> dict:
    """Write only Site opinions. Serialize simultaneous requests and reject stale versions."""
    with _LOCK:
        try:
            data = path.read_bytes()
            _check(ledger.digest(data) == version, _CONFLICT)
            review, before, after, newline = _parse(data)
            _check(not review["warning"], review["warning"])
            notes = review["notes"]
            _check(isinstance(changes, list) and 0 < len(changes) <= len(notes), "请检查修改列表。")
            seen = set()
            for change in changes:
                _check(isinstance(change, dict) and {"id", "status"} <= change.keys()
                       <= {"id", "status", "purpose", "category", "note"}
                       and type(change["id"]) is int, "核对意见格式不符。")
                key = str(change["id"])
                _check(key in notes and key not in seen, "审核编号不存在或重复，请刷新。")
                _check(notes[key]["stage"] != "已排除", "已排除记录不接受站点意见。")
                seen.add(key)
                notes[key]["edit"] = None if change["status"] == "清除" else _opinion(change)
            body = before + _table(notes, newline) + after
            updated = body.encode("utf-8-sig" if data.startswith(b"\xef\xbb\xbf") else "utf-8")
            result = _parse(updated)[0]
            ledger.atomic(path, data, updated)
            return result
        except OSError as exc:
            raise ValueError("保存失败，请检查核对单文件权限并刷新。") from exc
        except ValueError as exc:
            if "同时被修改" in str(exc):
                raise ValueError(_CONFLICT) from exc
            raise
