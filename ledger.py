"""青账对话账本。默认使用 Supabase 主库，--home 仅供隔离测试。"""
from tools import _bootstrap  # noqa: F401
import argparse
from contextlib import closing, contextmanager
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from time import sleep
from tempfile import NamedTemporaryFile

from accounting import (CATEGORIES, CREDITS, EMPTY, PURPOSES, TODAY, account_entries, account_name,
                        empty_month, fmt, missing_details, require)
from reports import render
from review_queue import available, batches, begin_zero_import, counts, decide, inbox, initialize, review_page, stage
from import_pages import render_library
import refund_links
from storage import month_key, post, snapshot
from wechat_reader import read_wechat
from alipay_reader import read_alipay
from sources import ALL, WECHAT, ALIPAY

READERS = {"wechat": (read_wechat, WECHAT), "alipay": (read_alipay, ALIPAY)}
CATALOG_ONLY = {*READERS, "link-refunds"}

HOME = Path(r"E:\lifeos\个人账单")
VAULT = Path(r"E:\lifeos\main\财务\记账")
# First deployment only. A different source note requires reconciliation before adoption.
EMPTY_NOTE = "90c56ada3035672e1f59300c6c23e7144c364aeb8b652302f69f77374ef32bbf"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def content(path):
    return path.read_bytes() if path.exists() else None


def atomic(path, original, data):
    if original == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False, suffix=".tmp") as tmp:
        tmp.write(data)
    try:
        # Folder Notes sometimes keeps its new, empty index open for a moment.
        for attempt in range(6):
            require(content(path) == original, f"{path.name} 同时被修改，请先核对")
            try:
                os.replace(tmp.name, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                sleep(0.1 * (attempt+1))
        require(path.read_bytes() == data, f"{path.name} 回读不符")
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def check(db):
    require(db.execute("PRAGMA user_version").fetchone()[0] in (1, 2), "账本版本不符")
    require(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "数据库完整性检查失败")
    require(not db.execute("PRAGMA foreign_key_check").fetchall(), "账本关联异常")


@contextmanager
def connect(path, mode="ro"):
    with closing(sqlite3.connect(path.as_uri()+"?mode="+mode, uri=True, timeout=10)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        require(db.execute("PRAGMA user_version").fetchone()[0] in (1, 2), "账本版本不符")
        yield db


def backup(path, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=dest.parent, delete=False, suffix=".tmp") as tmp:
        filename = Path(tmp.name)
    try:
        with connect(path) as src, closing(sqlite3.connect(filename)) as copy:
            src.backup(copy)
            check(copy)
        os.replace(filename, dest)
    finally:
        filename.unlink(missing_ok=True)


class Ledger:
    def __init__(self, home):
        self.home = home.resolve() if home else HOME
        self.path = self.home / "ledger.sqlite3"
        self.manifest = self.home / "reports.json"
        if home:
            require(self.home != HOME.resolve(), "--home 仅供隔离测试，不能使用原账本目录")
            self.folder = self.home / "reports"
            self.backups = self.home / "backups"
        else:
            self.folder = VAULT
            self.backups = Path(os.environ["LOCALAPPDATA"]) / "PersonalLedger" / "backups"
            require(self.folder.is_dir(), "找不到 main 库的记账目录")

    @property
    def catalog(self):
        return self.home / "导入记录库" / "imports.sqlite3"

    def attach_catalog(self, db, *, write=False, preview=False):
        if preview:
            db.execute("ATTACH DATABASE ':memory:' AS imports")
            if self.catalog.exists():
                with connect(self.catalog) as original:
                    db.deserialize(original.serialize(), name="imports")
            else:
                initialize(db)
        elif write:
            self.catalog.parent.mkdir(parents=True, exist_ok=True)
            db.execute("ATTACH DATABASE ? AS imports", (str(self.catalog),))
            if not available(db):
                require(not db.execute("SELECT 1 FROM imports.sqlite_master WHERE type='table'").fetchone(),
                        "已有未知的导入库，未初始化")
                initialize(db)
                db.commit()
        elif self.catalog.exists():
            db.execute("ATTACH DATABASE ? AS imports", (self.catalog.as_uri()+"?mode=ro",))

    def catalog_plan(self, db, export=False):
        test = self.home != HOME
        items = inbox(db)
        pages = render_library(batches(db), items, TODAY, test)
        prefix = "测试/" if test else ""
        index = "测试/测试记录" if test else "导入记录库"
        pages[prefix+"待审核.md"] = review_page(items, test) + f"\n[[财务/导入记录库/{index}|返回导入记录]]\n"
        if export:
            require(test and self.home.parent == HOME / "导入测试", "只允许发布已指定的隔离审核记录")
        root = (VAULT.parent if not test or export else self.folder) / "导入记录库"
        manifest = self.catalog.parent / ("published.json" if export else "pages.json")
        old = content(manifest)
        updates, state = self.page_changes(pages, json.loads(old or b"{}"), root)
        return updates, manifest, old, state

    def publish_library(self, db, report, export=False):
        db.execute("BEGIN IMMEDIATE")
        require(db.execute("PRAGMA imports.integrity_check").fetchone()[0]=="ok"
                and not db.execute("PRAGMA imports.foreign_key_check").fetchall(), "导入记录库检查失败")
        backup(self.catalog, self.backups / "导入记录库" / f"{TODAY}.sqlite3")
        for publish_test in ([False, True] if export else [False]):
            updates, manifest, old, new = self.catalog_plan(db, publish_test)
            for path, before, after in updates:
                atomic(path, before, after)
            atomic(manifest, old, new)
        db.commit()
        return {**report,"导入记录库":str(self.catalog),"批次数":len(batches(db)),**counts(inbox(db))}


    def init(self):
        require(not self.path.exists(), "已有数据库，禁止重复初始化。可用 sync 重建报表")
        require(not self.manifest.exists(), "已有报表清单，请先核对是否缺少数据库")
        self.home.mkdir(parents=True, exist_ok=True)
        note = self.folder / "个人账本.md"
        original = content(note)
        hashes = {}
        if original is not None:
            require(digest(original) == EMPTY_NOTE, "已有非空或已修改的个人账本，请先核对原数据")
            hashes[note.name] = digest(original)
            atomic(self.backups / "原始个人账本.md", None, original)
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        with NamedTemporaryFile(dir=self.home, delete=False, suffix=".tmp") as tmp:
            filename = Path(tmp.name)
        try:
            with closing(sqlite3.connect(filename)) as db:
                db.executescript(schema)
                with db:
                    db.executemany("INSERT INTO categories(kind,name) VALUES('支出',?)",
                                   [(c,) for c in sorted(CATEGORIES)])
                check(db)
                self.plan(snapshot(db), hashes)
            # A link creates the DB atomically and never replaces an existing database.
            os.link(filename, self.path)
        finally:
            filename.unlink(missing_ok=True)
        atomic(self.manifest, None, json.dumps(hashes, ensure_ascii=False).encode("utf-8"))

    def plan(self, data, hashes, db=None):
        rows, months, budgets, balances = data
        periods = months.copy()
        for name in hashes:
            # A correction can move the final transaction out of a month. Clear the old report too.
            match = re.fullmatch(r"月度账单/(\d{4}-\d{2})\.md", name)
            if match:
                periods.setdefault(month_key(match[1]), empty_month())
        pages = render(rows, periods, TODAY, budgets, balances)
        return self.page_changes(pages, hashes, self.folder)

    @staticmethod
    def page_changes(pages, hashes, folder):
        changes, updated = [], {}
        for name, text in pages.items():
            path = folder / name
            require(path.resolve().is_relative_to(folder.resolve()), "报表路径超出记账目录")
            old, new = content(path), text.encode("utf-8")
            if old != new:
                # Obsidian Folder Notes can create an empty note when the folder first appears.
                blank_index = (old == b"" and name not in hashes and path.stem == path.parent.name)
                require(old is None or blank_index or digest(old) == hashes.get(name),
                        f"报表 {name} 有手动改动，已保留。请先核对改动")
                changes.append((path, old, new))
            updated[name] = digest(new)
        return changes, json.dumps(updated, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8")

    def publish(self, db, report, archive):
        # Serialize backup and publishing with writers. A failed publish can be replayed with sync.
        db.execute("BEGIN IMMEDIATE")
        if archive:
            backup(self.path, self.backups / f"{TODAY}.sqlite3")
        check(db)
        data = snapshot(db)
        before = self.manifest.read_bytes()
        changes, manifest = self.plan(data, json.loads(before), db)
        for path, old, new in changes:
            atomic(path, old, new)
        atomic(self.manifest, before, manifest)
        db.commit()
        report.update({"更新报表": len(changes), "报表总数": len(json.loads(manifest)),
                       "完整性": "ok", "记录总数": len(data[0])})
        return report


def details(rows, args):
    """Filter original records before calculating any one-account totals."""
    account = account_name(getattr(args, "account", None))
    source = getattr(args, "source", None)
    purpose = getattr(args, "purpose", None)
    for row in rows.values():
        if not row["日期"].startswith(args.month or "") or (source and row["来源"] != source):
            continue
        if row["类型"] in CREDITS:
            row = {**row, "原单用途": rows[row["原单"]]["支出用途"]}
        if purpose and row.get("支出用途", row.get("原单用途")) != purpose:
            continue
        missing = missing_details(row)
        if missing:
            row = {**row, "待补字段": missing}
        elif getattr(args, "incomplete", False):
            continue
        if not account:
            yield row
            continue
        for name, movement, other in account_entries(row):
            if name == account:
                yield {**row, "对账账户": name, "对方账户": other, "变动": movement}


def filtered(rows, args):
    if args.account is not None:
        require(account_name(args.account) not in ("", EMPTY), "请填写要核对的账户名称")
    records = list(details(rows, args))
    output = {"状态": "筛选流水", "记录总数": len(records), "明细": records}
    if args.source:
        output.update({"来源": args.source, "状态": "按来源查流水"})
    if args.purpose:
        output["支出用途"] = args.purpose
    if args.account:
        incoming = sum((r["变动"] for r in records if r["变动"] > 0), Decimal(0))
        outgoing = sum((-r["变动"] for r in records if r["变动"] < 0), Decimal(0))
        output.update({"状态": "按账户对账", "账户": account_name(args.account),
                       "流入": incoming, "流出": outgoing, "净变动": incoming-outgoing})
    return output


def result(data, args, status, changes=None):
    rows, months, budgets, balances = data
    selected = args.month
    obj = {"状态": status, "记录总数": len(rows), "变更": changes or [],
           "按月": {m:v for m,v in months.items() if not selected or selected == m},
           "预算": {m:v for m,v in budgets.items() if not selected or selected == m},
           "已盘点余额": {k: v[2] for k,v in balances.items()}}
    if args.details:
        obj["明细"] = list(details(rows, args))
    return obj


def begin_request(db, args, payload, preview):
    if args.command == "alipay" and any(row["amount_cents"] == 0 for row in payload[1]):
        begin_zero_import(db, preview=preview)
    else:
        db.execute("BEGIN" if preview else "BEGIN IMMEDIATE")


def apply_request(db, args, payload, preview):
    if args.command == "batch":
        changes = post(db, payload, args.import_id)
        return result(snapshot(db), args, "预览，未写入" if preview else "已保存", changes)
    if args.command in READERS:
        outcome = stage(db, *payload, filename=args.file.name, sheet=payload[1][0]["sheet"],
                        source=READERS[args.command][1])
        require(not db.execute("PRAGMA imports.foreign_key_check").fetchone()
                and db.execute("PRAGMA imports.integrity_check").fetchone()[0]=="ok",
                "导入记录库检查失败，已停止导入")
    elif args.command == "link-refunds":
        outcome = refund_links.link(db, args.batch, payload)
    else:
        outcome = {"审核结果": decide(db, payload)}
    snapshot(db)
    return {"状态":"预览，未写入" if preview else "已保存", **outcome, **counts(inbox(db))}


def reject_legacy(command):
    hint = {
        "batch": "手动记账请用 ledger.py remote preview 和 ledger.py remote manual --write。",
        "review": "仅保存核对意见请用 ledger.py remote review --write，不会过账。",
        "sync": "备份主库请用 ledger.py remote backup，云端不回写 Obsidian。",
        "library": "查询导入批次请用 ledger.py remote batches，云端不发布本机报表。",
        "check": "查询主库状态请用 ledger.py remote status。",
        "show": "请用 ledger.py remote show 查询主库。",
        "inbox": "请用 ledger.py remote queue 查询导入记录。",
    }.get(command, "请用 ledger.py remote --help 查看可用操作。")
    raise ValueError(f"当前主库为 Supabase，已停用本机 {command}。{hint}隔离测试须显式指定 --home。")


def run(args):
    if args.home is None:
        reject_legacy(args.command)
    ledger = Ledger(args.home)
    if args.month:
        month_key(args.month)
    cmd = args.command
    if cmd == "init":
        ledger.init()
    if cmd == "inbox" or (cmd == "library" and not args.write):
        with connect(ledger.path) as db:
            ledger.attach_catalog(db)
            items = inbox(db)
            if args.source:
                items = [r for r in items if r["来源"] == args.source]
            if cmd == "library":
                batch_list = [b for b in batches(db) if not args.source or b["来源"] == args.source]
                return {"导入记录库":str(ledger.catalog),"批次":batch_list,**counts(items)}
            selected = [r for r in items if not args.issues or (r["状态"]=="待审核" and r["疑点"])]
            return {**counts(items),"明细":selected}
    if cmd == "show":
        with connect(ledger.path) as db:
            db.execute("BEGIN")
            data = snapshot(db)
            if args.source or args.account is not None or args.purpose or args.incomplete:
                return filtered(data[0], args)
            return result(data, args, "只读查询")
    if cmd == "check":
        with connect(ledger.path) as db:
            db.execute("BEGIN")
            check(db)
            data = snapshot(db)
            updates, manifest = ledger.plan(data, json.loads(ledger.manifest.read_bytes()), db)
            return {"完整性": "ok", "记录总数": len(data[0]), "报表总数": len(json.loads(manifest)),
                    "待更新": [p.name for p, _, _ in updates], "数据库": str(ledger.path),
                    "备份目录": str(ledger.backups)}
    if cmd in CATALOG_ONLY or cmd in ("batch","review"):
        payload = (READERS[cmd][0](args.file, args.limit) if cmd in READERS else
                   json.loads(sys.stdin.buffer.read().decode("utf-8-sig"), parse_float=Decimal))
        if not args.write:
            with connect(ledger.path) as src, closing(sqlite3.connect(":memory:")) as tmp:
                src.backup(tmp)
                tmp.row_factory = sqlite3.Row
                tmp.execute("PRAGMA foreign_keys=ON")
                if ledger.catalog.exists() or cmd != "batch":
                    ledger.attach_catalog(tmp,preview=True)
                begin_request(tmp, args, payload, True)
                return apply_request(tmp, args, payload, True)
    with connect(ledger.path, "rw") as db:
        if cmd in CATALOG_ONLY or cmd in ("review","library") or (cmd == "batch" and ledger.catalog.exists()):
            ledger.attach_catalog(db,write=True)
        if cmd == "library":
            return ledger.publish_library(db, {}, export=args.publish_test)
        if cmd in CATALOG_ONLY or cmd in ("batch","review"):
            db.execute("PRAGMA cache_spill=OFF")
            begin_request(db, args, payload, False)
            output = apply_request(db, args, payload, False)
            if cmd in CATALOG_ONLY or cmd == "review":
                ledger.catalog_plan(db)
                backup(ledger.catalog, ledger.backups / "导入记录库" / "previous.sqlite3")
            if cmd not in CATALOG_ONLY:
                ledger.plan(snapshot(db), json.loads(ledger.manifest.read_bytes()), db)
                backup(ledger.path, ledger.backups / "previous.sqlite3")
            db.commit()
            db.execute("PRAGMA foreign_keys=ON")
        else:
            output = {"状态": "初始化完成" if cmd == "init" else "已同步"}
        try:
            if cmd in CATALOG_ONLY or cmd == "review":
                output = ledger.publish_library(db,output)
                if cmd in CATALOG_ONLY:
                    return output
            return ledger.publish(db, output, archive=True)
        except Exception as exc:
            raise ValueError(f"数据库已保存，请勿重复提交。检查后用 library --write 刷新导入库，sync 刷新账本。{exc}") from exc


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    command = argv[0] if argv else ""
    if command in ("remote", "show", "inbox", "library"):
        import qz_remote
        if command == "library" and any(flag in argv for flag in ("--write", "--publish-test")):
            reject_legacy(command)
        actions = {"show": "show", "inbox": "queue", "library": "batches"}
        remote_args = list(argv[1:])
        if command in actions:
            remote_args.insert(0, actions[command])
            if command in ("inbox", "library") and not any(
                    flag == "--scope" or flag.startswith("--scope=") for flag in argv[1:]):
                remote_args[1:1] = ["--scope", "live"]
        try:
            qz_remote.main(remote_args)
        except (RuntimeError, ValueError, OSError, EOFError, KeyError, TypeError) as exc:
            raise ValueError(str(exc) if isinstance(exc, RuntimeError) else "云端请求未完成，请检查授权和请求格式。") from None
        return
    if command in ("init", "sync", "check", "batch", "review", *CATALOG_ONLY):
        reject_legacy(command)
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="主库命令见 ledger.py remote --help。show、inbox、library 默认查询主库。")
    parser.add_argument("--home", type=Path, help="隔离测试目录，数据库、报表和备份都在该目录中")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, (_, label) in READERS.items():
        ingest = commands.add_parser(name, help=label + "到待审核清单")
        ingest.add_argument("file", type=Path)
        ingest.add_argument("--limit", type=int, required=True)
        ingest.add_argument("--write", action="store_true")
    pending = commands.add_parser("inbox")
    pending.add_argument("--issues", action="store_true")
    pending.add_argument("--source", choices=(WECHAT, ALIPAY))
    registry = commands.add_parser("library", help="查看或刷新独立导入记录库")
    modes = registry.add_mutually_exclusive_group()
    modes.add_argument("--write", action="store_true")
    modes.add_argument("--source", choices=(WECHAT, ALIPAY))
    registry.add_argument("--publish-test", action="store_true", help="在 Obsidian 展示测试批次")
    commands.add_parser("review").add_argument("--write", action="store_true")
    links = commands.add_parser("link-refunds", help="在导入库按退款编号和原单编号关联支付宝待审记录")
    links.add_argument("--batch", required=True, help="退款所在的导入批次")
    links.add_argument("--write", action="store_true", help="保存关联，保持待审核")
    for cmd in ("init","sync","check"):
        commands.add_parser(cmd)
    for cmd in ("show","batch"):
        child = commands.add_parser(cmd)
        child.add_argument("--details", action="store_true")
        child.add_argument("--month")
        if cmd == "show":
            child.add_argument("--source", choices=ALL, help="只列指定来源的原始流水")
            child.add_argument("--account", help="按实际账户核对流入、流出、净变动及逐笔明细")
            child.add_argument("--purpose", choices=PURPOSES, help="按支出用途列原单和关联的退款、报销回款")
            child.add_argument("--incomplete", action="store_true", help="仅列历史缺少支出用途或账户的流水")
        if cmd == "batch":
            child.add_argument("--import-id", help="外部账单批次的唯一标识")
            child.add_argument("--write", action="store_true", help="保存并生成报表，默认仅预览")
    parser.set_defaults(month=None, details=False)
    args = parser.parse_args(argv)
    print(json.dumps(run(args), ensure_ascii=False, default=fmt, indent=2))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except (sqlite3.Error, ValueError, TypeError, KeyError, OSError, OverflowError) as error:
        sys.exit(f"核对未通过：{error}")

