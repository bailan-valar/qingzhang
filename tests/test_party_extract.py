"""All previews and confirmations use isolated fake Downloads, ledger, backups and vault."""
import os
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import patch

import ledger
from party_extract import handle
from plugin_bridge import _book
from review_queue import stage
from sources import ALIPAY, WECHAT
from tests.test_party_counts import csv_bytes, xlsx_bytes


class PartyExtractTest(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(Path,"home",return_value=self.root))
        self.enterContext(patch.object(ledger,"HOME",self.root/"data"))
        self.enterContext(patch.object(ledger,"VAULT",self.root/"vault"/"记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA":str(self.root/"local")}))
        ledger.VAULT.mkdir(parents=True)
        self.downloads = self.root/"Downloads"
        self.downloads.mkdir()
        self.book = _book("test")
        self.assertTrue(self.book.home.is_relative_to(self.root))
        self.book.init()

    def sample(self, data, filename="示例.csv", book=None):
        book = book or self.book
        self.assertTrue(book.home.is_relative_to(self.root))
        file = self.downloads/filename
        file.write_bytes(data)
        read,source = ledger.READERS["wechat" if file.suffix==".xlsx" else "alipay"]
        digest, entries = read(file,1)
        with ledger.connect(book.path,"rw") as db:
            book.attach_catalog(db,write=True)
            with db:
                receipt = stage(db,digest,entries,file.name,entries[0]["sheet"],source)
            book.publish_library(db,{},export=book is self.book)
        return receipt["批次"]

    def preview(self, party="示例超市", source=ALIPAY, **kwargs):
        return handle(self.book,dict(op="extract-preview",scope="test",来源=source,交易对方=party,**kwargs))

    def confirm(self, preview, party="示例超市", source=ALIPAY, **kwargs):
        return handle(self.book,dict(op="extract-confirm",scope="test",来源=source,交易对方=party,
                                     token=preview["token"],**kwargs))

    def snapshot(self):
        return {p:p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_exact_group_preview_commit_replay_and_zero(self):
        self.sample(csv_bytes())
        before = self.snapshot()
        preview = self.preview()
        self.assertEqual([preview[k] for k in ("count","added","existing","zero","batchId")],[2,1,1,0,""])
        self.assertEqual(self.snapshot(),before)
        with self.assertRaisesRegex(ValueError,"重新预览"):
            self.confirm(preview,party="示例用户")
        result = self.confirm(preview)
        self.assertEqual(result["batchId"],"ALI-0002")
        self.assertEqual(self.book.path.read_bytes(),before[self.book.path])
        with ledger.connect(self.book.backups/"导入记录库"/"previous.sqlite3") as db:
            self.assertEqual([r[0] for r in db.execute("SELECT id FROM batches")],["ALI-0001"])
            self.assertEqual(db.execute("SELECT count(*) FROM review_items").fetchone()[0],1)
        self.assertTrue((ledger.VAULT.parent/"导入记录库"/"测试"/"批次"/"ALI-0002.md").exists())
        with ledger.connect(self.book.catalog) as db:
            self.assertEqual([tuple(r) for r in db.execute("SELECT source_row,status FROM review_items ORDER BY id")],
                             [(3,"待审核"),(4,"待审核")])
        after=self.snapshot()
        with self.assertRaisesRegex(ValueError,"重新预览"):
            self.confirm(preview)
        duplicate = self.preview()
        self.assertEqual((duplicate["existing"],duplicate["added"]),(2,0))
        zero = self.preview("示例用户")
        self.assertEqual((zero["zero"],zero["added"]),(1,0))
        with self.assertRaisesRegex(ValueError,"没有新增"):
            self.confirm(zero,"示例用户")
        self.assertEqual(after,self.snapshot())

    def test_xlsx_preserves_row_numbers_and_rejects_expiry_or_changed_file(self):
        data = xlsx_bytes()
        batch = self.sample(data,"账单.xlsx")
        before = self.snapshot()
        with patch("party_extract.time",return_value=500):
            preview = self.preview(source=WECHAT,batch=batch)
        with self.assertRaisesRegex(ValueError,"过期"):
            self.confirm(preview,source=WECHAT,batch=batch)
        self.assertEqual(before,self.snapshot())
        preview = self.preview(source=WECHAT,batch=batch)
        result = self.confirm(preview,source=WECHAT,batch=batch)
        self.assertEqual(result["batchId"],"WX-0002")
        with ledger.connect(self.book.catalog) as db:
            self.assertEqual(tuple(db.execute("SELECT first_row,last_row,total FROM batches WHERE id='WX-0002'").fetchone()),
                             (4,4,1))
        (self.downloads/"账单.xlsx").write_bytes(b"replaced")
        with self.assertRaisesRegex(ValueError,"指纹"):
            self.preview(source=WECHAT,batch=batch)

    def test_multi_file_select_batch_invalid_request_and_status_changes(self):
        batch = self.sample(csv_bytes())
        self.sample(csv_bytes(),"另存.csv")
        self.assertEqual(self.preview()["added"],1)
        self.sample(csv_bytes(encoding="utf-8"),"其他.csv")
        with self.assertRaisesRegex(ValueError,"单个导入批次"):
            self.preview()
        for party in ("", "?", "支付宝", "*商户", "示例****", "发出群红包", "wxid_abc123", "商户13812345678"):
            with self.subTest(party=party), self.assertRaises(ValueError):
                self.preview(party,batch=batch)
        with self.assertRaises(ValueError):
            self.preview(batch=batch,path="外部路径.csv")
        preview = self.preview(batch=batch)
        with self.assertRaises(ValueError):
            self.confirm(preview,batch="ALI-0002")
        with ledger.connect(self.book.catalog,"rw") as db:
            with db:
                db.execute("UPDATE review_items SET status='已排除' WHERE id=1")
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError,"重新预览"):
            self.confirm(preview,batch=batch)
        self.assertEqual(before,self.snapshot())

    def test_conflicts_block_whole_selection_with_line_number(self):
        data = csv_bytes(encoding="utf-8")
        missing = self.sample(data.replace(b"key-2",b""),"缺失.csv")
        duplicate = self.sample(data.replace(b"key-2",b"private-id"),"重复.csv")
        invalid = self.sample(data.replace(",20,退款成功".encode(),",bad,退款成功".encode()),"异常.csv")
        clean = self.sample(data)
        with ledger.connect(self.book.catalog,"rw") as db:
            with db:
                db.execute("UPDATE review_items SET amount_cents=amount_cents+1 WHERE id=1")
        before = self.snapshot()
        for batch, expected in ((missing,"第 4 行"),(duplicate,"第 3、4 行"),(invalid,"第 4 行"),(clean,"第 3 行")):
            with self.subTest(batch=batch), self.assertRaisesRegex(ValueError,expected):
                self.preview(batch=batch)
        self.assertEqual(before,self.snapshot())

    def test_distinct_scopes_and_multiline_csv(self):
        data = csv_bytes(encoding="utf-8").replace(b"key-2,",b'key-2,"line-one\nline-two"')
        data = data.replace("示例用户,收入,0.00".encode(),"示例超市,收入,1.00".encode())
        self.sample(data)
        live = _book("live")
        self.assertTrue(live.home.is_relative_to(self.root))
        live.init()
        self.sample(data,book=live)
        request = dict(op="extract-preview",scope="live",来源=ALIPAY,交易对方="示例超市")
        with self.assertRaisesRegex(ValueError,"核对导入记录库"):
            handle(self.book,request)
        before = self.snapshot()
        preview = handle(live,request)
        self.assertEqual((preview["added"],preview["existing"]),(2,1))
        self.assertEqual(before,self.snapshot())
        request.update(op="extract-confirm",token=preview["token"])
        self.assertEqual(handle(live,request)["batchId"],"ALI-0002")
        self.assertEqual(live.path.read_bytes(),before[live.path])
        self.assertEqual(self.book.catalog.read_bytes(),before[self.book.catalog])
        with ledger.connect(live.catalog) as db:
            self.assertEqual([r[0] for r in db.execute("SELECT source_row FROM review_items ORDER BY id")],[3,4,6])

    def test_report_conflict_rolls_back_selection(self):
        self.sample(csv_bytes())
        preview = self.preview()
        page = ledger.VAULT.parent/"导入记录库"/"测试"/"测试记录.md"
        page.write_text("手动保留",encoding="utf-8")
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError,"手动改动"):
            self.confirm(preview)
        self.assertEqual(before,self.snapshot())
