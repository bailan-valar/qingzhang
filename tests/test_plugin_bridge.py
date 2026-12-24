"""The plugin's read and write paths against disposable, synthetic databases."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ledger
from plugin_bridge import TEST_FOLDER, handle
from review_queue import stage


def example(n=1):
    return {"row_no":18+n, "at":"2025-02-01 11:02:35", "direction":"支出",
            "amount_cents":1200+n, "trade_no":f"serial-1234567890123456{n}",
            "summary":"模拟消费", "issues":[] if n==1 else ["核对明细"],
            "raw":{"交易对方":"示例商户", "支付方式":"卡 1234567890123456",
                   "交易单号":"不应输出", "商品":"模拟商品", "备注":"备注 12345678901"},
            "proposal":[{"类型":"支出","金额":f"12.0{n}","一级分类":"吃","账户":"微信零钱","支出用途":"个人日常支出"}]}


class BridgeTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(ledger, "HOME", root/"db"))
        self.enterContext(patch.object(ledger, "VAULT", root/"vault"/"记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA":str(root/"local")}))
        ledger.VAULT.mkdir(parents=True)
        self.root = root
        self.live = ledger.Ledger(None)
        self.test = ledger.Ledger(ledger.HOME/"导入测试"/TEST_FOLDER)
        for book in (self.live,self.test):
            self.assertTrue(book.path.is_relative_to(root))
            book.init()
            with ledger.connect(book.path, "rw") as db:
                book.attach_catalog(db, write=True)
                with db:
                    stage(db, "a"*64, [example(),example(2)])
                book.publish_library(db, {}, export=book is self.test)
                book.publish(db, {}, archive=True)

    def call(self, op, **kwargs):
        result = handle({"op":op,**kwargs})
        self.assertTrue(result["ok"], result.get("error"))
        return result

    def detail(self, scope="test", batch="WX-0001"):
        return self.call("detail",scope=scope,batch=batch)["items"]

    def request(self, i=1, scope="test", **extra):
        version = self.detail(scope)[i-1]["版本"]
        return {"scope":scope,"batch":"WX-0001","version":version,
                "decision":{"编号":i,"操作":"通过",**extra}}

    def files(self):
        return {p:p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_lists_previews_do_not_write_or_expose_numbers(self):
        before = self.files()
        data = self.call("list")
        self.assertEqual(data["scopes"]["live"]["flagged"],1)
        self.assertEqual(data["scopes"]["test"]["batches"][0]["待审核"],2)
        rows = self.detail()
        self.assertEqual([r["本批行"] for r in rows],[19,20])
        self.assertEqual(rows[0]["原始"]["交易对方"],"示例商户")
        self.assertEqual(rows[0]["单号尾号"],"4561")
        self.assertNotIn("12345678901",json.dumps(rows))
        self.assertNotIn("交易单号",rows[0]["原始"])
        self.call("preview", **self.request())
        self.assertEqual(before,self.files())

    def test_commit_is_scoped_and_replay_protected(self):
        before = self.live.path.read_bytes(), self.live.catalog.read_bytes()
        req = self.request()
        self.assertFalse(handle({"op":"commit", **req,"scope":"live"})["ok"])
        self.assertFalse(handle({"op":"commit", **req,"scope":"other"})["ok"])
        self.assertFalse(handle({"op":"commit", **req,"batch":"WX-0002"})["ok"])
        result = self.call("commit", **req)
        self.assertEqual(result["status"],"已入账")
        self.assertFalse(handle({"op":"commit", **req})["ok"])
        rows = self.detail()
        self.assertEqual(rows[0]["已记分录"][0]["来源"],"微信导入")
        self.assertNotIn("订单号",rows[0]["已记分录"][0])
        self.assertTrue(rows[0]["审核时间"])
        self.assertEqual(rows[1]["状态"],"待审核")
        self.assertTrue((self.test.backups/"previous.sqlite3").is_file())
        self.assertTrue((self.test.backups/"导入记录库"/"previous.sqlite3").is_file())
        self.assertIn("已入账 1 笔",(ledger.VAULT.parent/"导入记录库"/"测试"/"测试记录.md").read_text(encoding="utf8"))
        self.assertEqual(before,(self.live.path.read_bytes(), self.live.catalog.read_bytes()))
        self.assertEqual(self.detail("live")[0]["状态"],"待审核")

    def test_flagged_amount_and_exclusion(self):
        self.assertFalse(handle({"op":"commit", **self.request(2)})["ok"])
        invalid = self.request(2, 说明="测试", 分录=[{"类型":"支出","金额":"13","一级分类":"吃"}])
        self.assertFalse(handle({"op":"commit", **invalid})["ok"])
        excluded = self.request(2, scope="live", 操作="排除", 说明="重复记账")
        self.call("commit", **excluded)
        self.assertEqual(self.detail("live")[1]["状态"], "已排除")
        self.assertEqual(self.detail()[1]["状态"], "待审核")
        with ledger.connect(self.live.path) as db:
            self.assertFalse(ledger.snapshot(db)[0])

    def test_duplicate_and_unlinked_rows(self):
        with ledger.connect(self.test.path, "rw") as db:
            self.test.attach_catalog(db,write=True)
            with db:
                stage(db,"b"*64,[{**example(),"row_no":30}])
                db.execute("INSERT INTO imports.batch_rows VALUES('WX-0002',31,NULL,1)")
        rows = self.detail(batch="WX-0002")
        self.assertEqual(rows[0]["本批行"],30)
        self.assertEqual(rows[0]["原表行"],19)
        self.assertTrue(rows[0]["重复"])
        self.assertEqual(rows[1]["状态"],"已去重")
        self.assertIsNone(rows[1]["编号"])
        self.assertFalse(handle({"op":"commit", **self.request(),"batch":"WX-0002"})["ok"])
        self.call("commit",**{**self.request(),"batch":"WX-0002","version":rows[0]["版本"]})
        self.assertEqual(self.detail()[0]["状态"],"已入账")
        self.assertEqual(self.call("list")["scopes"]["test"]["pending"],1)

    def test_stale_and_report_conflict_no_writes(self):
        stale = self.request()
        with ledger.connect(self.test.path,"rw") as db:
            self.test.attach_catalog(db,write=True)
            with db:
                db.execute("UPDATE imports.review_items SET summary='更正' WHERE id=1")
        self.assertFalse(handle({"op":"commit",**stale})["ok"])
        report = ledger.VAULT.parent/"导入记录库"/"测试"/"待审核.md"
        report.write_text("保留手动内容",encoding="utf8")
        before = self.files()
        self.assertFalse(handle({"op":"commit",**self.request()})["ok"])
        self.assertEqual(before,self.files())

    def test_committed_but_not_published_cannot_be_replayed(self):
        req = self.request()
        with patch.object(ledger.Ledger,"publish_library",side_effect=OSError("simulation")):
            result = handle({"op":"commit",**req})
        self.assertFalse(result["ok"])
        self.assertTrue(result["committed"])
        self.assertEqual(self.detail()[0]["状态"],"已入账")
        self.assertFalse(handle({"op":"commit",**req})["ok"])
