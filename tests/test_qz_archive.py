"""Synthetic ledger and Obsidian snapshots, entirely in disposable directories."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ledger
from plugin_bridge import TEST_FOLDER
import qz_archive as archive
from sources import ALIPAY


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(ledger, "HOME", self.root / "home"))
        self.enterContext(patch.object(ledger, "VAULT", self.root / "vault" / "记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root / "local")}))
        ledger.VAULT.mkdir(parents=True)
        self.sheet = ledger.VAULT.parent / "手机核账" / "支付宝对话核对单.md"
        self.sheet.parent.mkdir()
        self.sheet.write_bytes(("\ufeff" + "核对🧾\r\n" * 9000).encode())
        (ledger.VAULT / "公司账本.md").write_text("other", encoding="utf8")
        self.live = ledger.Ledger(None)
        self.test = ledger.Ledger(ledger.HOME / "导入测试" / TEST_FOLDER)
        for book in (self.live, self.test):
            self.assertTrue(book.home.is_relative_to(self.root))
            book.init()
            with ledger.connect(book.path, "rw") as db, db:
                book.attach_catalog(db, write=True)
                ledger.stage(db, "f"*64, [dict(
                    row_no=11, at="2025-03-02 10:00:00", direction="支出", amount_cents=123,
                    trade_no="sample-order", summary="模拟单", raw={"商品": "货品"},
                    issues=["模拟待核"], proposal=[],
                )], filename=r"C:\private\sheet.csv", source=ALIPAY)
        with ledger.connect(self.live.path, "rw") as db, db:
            ledger.post(db, [{"类型": "支出", "日期": "2025-03-01", "金额": "12.35", "账户": "现金",
                              "支出用途": "个人日常支出", "一级分类": "吃", "备注": "模拟午餐"}])
        with ledger.connect(self.live.path, "rw") as db:
            self.live.publish(db, {}, archive=False)

    def test_complete_snapshot_and_round_trip(self):
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        expected = archive.extra_rows()
        backup = archive.make_backup()
        self.assertEqual(expected, archive.extra_rows(backup))
        self.assertTrue(all(path.read_bytes() == data for path, data in before.items()))
        self.assertEqual(list(backup.rglob("公司账本.md")), [])
        self.assertTrue((backup / "Obsidian" / "记账" / "账户管理.md").is_file())
        self.assertTrue((backup / self.test.path.relative_to(ledger.HOME)).is_file())
        rows = dict(expected)
        self.assertEqual(len(rows), len(expected))
        self.assertEqual(rows["live:transactions:1"]["amount_cents"], 1235)
        self.assertEqual(rows["live:review_items:1"]["trade_no"], "sample-order")
        self.assertEqual(rows["test:batches:1"]["filename"], "sheet.csv")
        full = "".join(x["text"] for k, x in sorted(rows.items()) if k.startswith("review:markdown:"))
        self.assertEqual(full.encode(), self.sheet.read_bytes())
        self.assertLess(max(len(json.dumps(v).encode()) for v in rows.values()), 96 * 1024)
        backup_sheet = backup / "Obsidian" / "手机核账" / self.sheet.name
        backup_sheet.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "备份校验失败"):
            archive.extra_rows(backup)

    def test_changed_during_copy_invalidates_staged_backup(self):
        original = archive._copy_database
        def change(src, dst):
            original(src, dst)
            self.sheet.write_bytes(b"changed")
        with patch.object(archive, "_copy_database", change):
            with self.assertRaisesRegex(ValueError, "变化"):
                archive.make_backup()
        self.assertEqual(list((ledger.HOME / "远端迁移备份").iterdir()), [])

    def test_unsupported_paths_not_copied(self):
        self.live.manifest.write_bytes(json.dumps({"公司账本.md": "anything"}).encode())
        with self.assertRaisesRegex(ValueError, "非个人报表路径"):
            archive.make_backup()

    def test_large_records_not_truncated(self):
        value = "巨大值" * 30000
        with ledger.connect(self.live.catalog, "rw") as db, db:
            db.execute("UPDATE review_items SET summary=?", (value,))
        rows = archive.extra_rows()
        chunks = [x for k, x in rows if k.startswith("live:review_items:1:part:")]
        self.assertLess(max(len(json.dumps(x).encode()) for x in chunks), 96 * 1024)
        self.assertEqual(json.loads("".join(x["text"] for x in chunks))["summary"], value)
