"""Read-only preparation of the personal ledger migration. No network client here."""
import _bootstrap  # noqa: F401
from contextlib import closing
from datetime import datetime, timedelta, timezone
from itertools import zip_longest
import json
from pathlib import Path, PureWindowsPath
import re
import sqlite3
from tempfile import TemporaryDirectory

import ledger
from accounting import require
from plugin_bridge import TEST_FOLDER


_CN = timezone(timedelta(hours=8))
_TEST = Path("导入测试") / TEST_FOLDER
_CATALOG = Path("导入记录库") / "imports.sqlite3"
_REVIEW = Path("手机核账") / "支付宝对话核对单.md"
_VAULT = Path("Obsidian")
_DBS = (Path("ledger.sqlite3"), _CATALOG, _TEST / _CATALOG)
_LEDGER_TABLES = {
    "accounts", "budgets", "categories", "change_logs", "import_batches", "merchants",
    "projects", "rules", "transactions",
}
_IMPORT_TABLES = {"batches", "batch_rows", "history", "party_drafts", "refund_links", "review_items"}
_REPORT = re.compile(
    r"(?:个人账本|消费分析|账户管理|专项账单/专项账单|年度报告/(?:年度报告|[0-9]{4})"
    r"|月度账单/(?:月度账单|[0-9]{4}-[0-9]{2}))\.md"
)


def _stamp(paths):
    """Include write journals, even if they did not exist at the start."""
    result = {}
    for p in paths:
        for suffix in (("", "-wal", "-journal") if p.suffix == ".sqlite3" else ("",)):
            file = Path(str(p) + suffix)
            try:
                stat = file.stat()
            except FileNotFoundError:
                result[file] = None
            else:
                result[file] = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns,
                                ledger.digest(file.read_bytes()) if not suffix else None)
    return result


def _copy_database(src, dest):
    with ledger.connect(src) as db, closing(sqlite3.connect(dest)) as copy:
        db.execute("BEGIN")
        ledger.check(db)
        db.backup(copy)
        ledger.check(copy)
        # SQLite may update header counters when copying, so compare logical content.
        require(all(a == b for a, b in zip_longest(db.iterdump(), copy.iterdump())),
                "快照与源数据库内容不符")
        require(db.execute("PRAGMA user_version").fetchone()[0] ==
                copy.execute("PRAGMA user_version").fetchone()[0], "快照数据库版本不符")


def make_backup() -> Path:
    """Save a local, verified pre-cutover copy outside the project. Never replace an old copy."""
    home, vault = ledger.HOME.resolve(), ledger.VAULT.resolve()
    folder = home / "远端迁移备份"
    require(folder.resolve().parent == home and not folder.is_symlink(), "备份目录指向账本之外")
    folder.mkdir(exist_ok=True)
    manifest = home / "reports.json"
    manifest_bytes = manifest.read_bytes()
    files = {name: home / name for name in _DBS}
    test_book = _TEST / "ledger.sqlite3"
    if (home / test_book).is_file():
        files[test_book] = home / test_book
    files[Path("reports.json")] = manifest
    files[_VAULT / _REVIEW] = vault.parent / _REVIEW
    for key in json.loads(manifest_bytes):
        require(_REPORT.fullmatch(key), "发现非个人报表路径，未执行备份")
        files[_VAULT / "记账" / key] = vault / key
    for name, src in files.items():
        base = vault.parent if name.parts[0] == str(_VAULT) else home
        require(src.is_file() and src.resolve() == src and src.is_relative_to(base),
                f"迁移源缺失或路径异常：{name.name}")

    before = _stamp([*files.values(), home / test_book])
    stamp = datetime.now(_CN).strftime("%Y%m%d-%H%M%S-%f")
    target = folder / stamp
    with TemporaryDirectory(prefix=".prepare-", dir=folder) as tmp:
        stage = Path(tmp) / stamp
        hashes = {}
        for name, src in files.items():
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            if src.suffix == ".sqlite3":
                _copy_database(src, dest)
            else:
                dest.write_bytes(src.read_bytes())
                require(ledger.digest(dest.read_bytes()) == before[src][-1], "备份期间文件发生变化")
            hashes[name.as_posix()] = ledger.digest(dest.read_bytes())
        require((stage / "reports.json").read_bytes() == manifest_bytes and
                _stamp([*files.values(), home / test_book]) == before, "备份期间源数据发生变化，请重新备份")
        (stage / "checksums.json").write_text(
            json.dumps(hashes, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
        stage.rename(target)
    return target


def _parts(key, text, kind):
    # 6,000 Unicode characters stay within 96 KiB even with ASCII JSON escaping.
    size = 6000
    parts = max(1, (len(text) + size - 1) // size)
    for index in range(parts):
        yield f"{key}:part:{index:06d}", {
            "format": kind, "part": index, "parts": parts, "text": text[index*size:(index+1)*size],
        }


def _table_rows(path, scope, catalog):
    allowed = _IMPORT_TABLES if catalog else _LEDGER_TABLES
    with ledger.connect(path) as db:
        db.execute("BEGIN")
        ledger.check(db)
        tables = {row[0] for row in db.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        require(tables <= allowed and ("review_items" if catalog else "transactions") in tables,
                "发现未知数据库结构，未执行归档")
        info = {"version": db.execute("PRAGMA user_version").fetchone()[0], "tables": {}}
        for table in sorted(tables):
            rows = db.execute(f'SELECT rowid AS _rowid_, * FROM "{table}" ORDER BY rowid')
            info["tables"][table] = {"columns": [x[0] for x in rows.description[1:]], "count": 0}
            for row in rows:
                info["tables"][table]["count"] += 1
                record = dict(row)
                key = f"{scope}:{table}:{record.pop('_rowid_')}"
                if table == "batches":
                    record["filename"] = PureWindowsPath(record["filename"]).name
                encoded = json.dumps(record, allow_nan=False, separators=(",", ":"))
                if len(encoded) < 95 * 1024:
                    yield key, record
                else:
                    yield from _parts(key, encoded, "json")
        yield f"{scope}:{'catalog' if catalog else 'ledger'}:meta", info


def extra_rows(backup=None):
    """Private backend archive only. Use extra_rows(make_backup()) for a frozen snapshot.

    Keys contain database/table/rowid. Large values use numbered text fragments
    (join in order before decoding JSON). No source paths or report files are sent.
    """
    home = Path(backup).resolve() if backup is not None else ledger.HOME
    review = home / _VAULT / _REVIEW if backup is not None else ledger.VAULT.parent / _REVIEW
    paths = [home / name for name in _DBS] + [review]
    before = _stamp(paths)
    if backup is not None:
        hashes = json.loads((home / "checksums.json").read_bytes())
        require(all(before[p] and before[p][-1] == hashes.get(p.relative_to(home).as_posix())
                    for p in paths), "备份校验失败，未执行归档")
    # Do not hold SQLite transactions during a remote upload or send partial results on drift.
    output = []
    for i, path in enumerate(paths[:3]):
        output.extend(_table_rows(path, "test" if i == 2 else "live", i != 0))
    output.extend(_parts("review:markdown", review.read_bytes().decode("utf-8"), "markdown"))
    require(before == _stamp(paths), "读取期间源数据发生变化，请重新载入")
    return output
