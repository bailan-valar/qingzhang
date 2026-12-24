"""Obsidian 导入记录库。正式和测试分别渲染，输出相对导入记录库的路径。"""
import _bootstrap  # noqa: F401

import re
from pathlib import PureWindowsPath

from reports import _safe, _table
from review_queue import counts, review_page


def _link(path, label):
    return f"[[财务/导入记录库/{path}|{label}]]"


def render_library(batches, items, today, test) -> dict[str, str]:
    prefix = "测试/" if test else ""
    mode = "测试" if test else "正式"
    index = "测试/测试记录" if test else "导入记录库"
    queue = _link(prefix + "待审核", mode + "待审核")
    other = _link("导入记录库", "正式记录") if test else _link("测试/测试记录", "测试记录")
    heading = f"---\ntags: [财务, 导入记录]\nstorage: SQLite\nupdated: {today}\n---"
    lookup = {r["编号"]: r for r in items}
    pages, lines = {}, []

    for b in batches:
        code = b["编号"]
        if not re.fullmatch(r"[A-Za-z0-9_-]+", code):
            raise ValueError("导入批次编号格式异常")
        path = f"{prefix}批次/{code}"
        filename = _safe(PureWindowsPath(b["文件名"]).name)
        # 同一次导入中，同一交易可能出现多行。审核以唯一编号为准。
        selected = [lookup[n] for n in dict.fromkeys(b["范围编号"])]
        stats = counts(selected)
        pending = stats["待审核"]
        status = "已审核" if selected else "无新增"
        if pending:
            status = "待审核" if pending == len(selected) else "审核中"
        if not b["新增"] and b["重复"]:
            status = "全部重复"
        lines.append([_link(path, code), _safe(b["导入时间"]), _safe(b["来源"]), filename,
                      b["读取"], b["新增"], b["重复"], pending, stats["其中有疑点"], status])
        parts = [heading, f"# {mode}导入 · {code}", f"{_link(index, '返回' + mode + '记录')} · {queue}",
                 f"**{_safe(b['来源'])}**　{_safe(b['导入时间'])}（北京时间）",
                 f"文件 **{filename}**　工作表 {_safe(b['工作表'])}　第 {b['首行']} 至 {b['末行']} 行",
                 f"读取 {b['读取']} 行，新增 {b['新增']} 笔，重复 {b['重复']} 行。",
                 f"文件指纹 SHA-256　{_safe(b['指纹'])}"]
        if b["重复"]:
            parts.append("重复行沿用已有记录，不重复入账。以下按审核编号去重，原表行指首次导入时的行号。")
        if selected:
            # 审核页的 Markdown 正文含待审疑点、建议、审核结果和账本编号。
            body = review_page(selected, test).split("\n# ", 1)[1].partition("\n")[2]
            parts.append(body.strip())
            resolved = [r for r in selected if r["状态"] != "待审核" and r["疑点"]]
            if resolved:
                parts.extend(["## 已审核记录的原疑点", "\n".join(
                    f"- 第 {r['编号']} 笔　{_safe(' '.join(r['疑点']))}" for r in resolved)])
        else:
            parts.append("本次没有关联审核记录。")
        pages[path + ".md"] = "\n\n".join(parts) + "\n"

    totals = counts(items)
    summary = [heading, "# 测试记录" if test else "# 导入记录库", f"{queue} · {other}",
               f"**{mode}导入 {len(batches)} 批**　待审核 {totals['待审核']} 笔，其中有疑点 {totals['其中有疑点']} 笔。"
               f"已入账 {totals['已入账']} 笔，已排除 {totals['已排除']} 笔。",
               "> 测试记录与正式记录分开保存。测试审核及入账均不影响正式账本。"]
    if lines:
        summary.extend([_table("批次 导入时间 来源 源文件 读取 新增 重复 待审核 其中有疑点 状态", lines, range(4, 9)),
                        "点击批次查看明细。各批次展示所涉及记录的当前审核状态，顶部合计按审核编号去重。"])
    else:
        summary.append(f"暂无{mode}导入记录。")
    pages[index + ".md"] = "\n\n".join(summary) + "\n"
    if test:
        pages["测试/测试.md"] = f"{heading}\n\n# 测试导入\n\n{_link(index,'批次总览')} · {queue}\n"
    if batches:
        links = [f"- {_link(prefix+'批次/'+b['编号'],b['编号'])}　{b['导入时间']}　新增 {b['新增']} 笔" for b in batches]
        pages[prefix+"批次/批次.md"] = "\n".join([heading,"",f"# {mode}批次","",_link(index,"返回总览"),"",*links,""])
    return pages
