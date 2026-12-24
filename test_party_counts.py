"""Synthetic export samples and isolated catalogs only."""
from io import BytesIO
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import patch

import ledger
from party_counts import handle
from review_queue import stage
from sources import ALIPAY, WECHAT
from wechat_reader import HEADERS


def csv_bytes(name="示例超市", encoding="gb18030"):
    return (f"示例说明\n交易时间,交易对方,收/支,金额(元),交易状态,交易订单号,对方账号\n"
            f"2025-01-01 10:00:01,{name},支出,20,交易成功,private-id,private-account\n"
            f"2025-01-01 10:00:02,{name},不计收支,20,退款成功,key-2,\n"
            "2025-01-01 10:00:03,示例用户,收入,0.00,交易关闭,key-3,\n"
            "2025-01-01 10:00:04,?,支出,10,交易成功,key-4,\n"
            "2025-01-01 10:00:05,,收入,10,交易成功,key-5,\n"
            "-----\n").encode(encoding)


def xlsx_bytes(formula=False):
    from openpyxl import Workbook
    buf = BytesIO()
    book = Workbook()
    sheet = book.active
    sheet.append(["示例"])
    sheet.append(HEADERS)
    for i, party in enumerate(("示例超市","示例超市","/","发出群红包")):
        sheet.append(["2025-01-01 15:00:00","商户消费",party,"示例","支出",12,"零钱","支付成功",
                      f"wx-{i}", "private-account", "=2+2" if formula and i==3 else "/"])
    book.save(buf)
    book.close()
    return buf.getvalue()


class PartyCountsTest(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(Path,"home",return_value=self.root))
        self.downloads = self.root / "Downloads"
        self.downloads.mkdir()
        self.book = ledger.Ledger(self.root / "isolated")
        self.book.init()
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db,write=True)

    def register(self, filename, data, source=ALIPAY):
        entry = dict(row_no=3,trade_no="test",at="2025-01-01 10:00:01",direction="支出",
                     amount_cents=2000,summary="示例",issues=[],proposal=[],raw={})
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db,write=True)
            with db:
                return stage(db,ledger.digest(data),[entry],filename,source=source)["批次"]

    def count(self, **request):
        return handle(self.book,dict(op="party-counts",scope="test",**request))

    def snapshot(self):
        return {p:p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_scope_by_batch_reads_complete_file_once_per_fingerprint_without_side_effects(self):
        self.assertEqual(self.count()["files"],0)
        folder = self.downloads/"示例"
        folder.mkdir()
        data = csv_bytes()
        (folder/"示例.csv").write_bytes(data)
        batch = self.register("示例.csv",data)
        self.register("示例.csv",data)
        wx = xlsx_bytes()
        (self.downloads/"账单.xlsx").write_bytes(wx)
        self.register("账单.xlsx",wx,WECHAT)
        before = self.snapshot()
        result = self.count(batch=batch)
        self.assertTrue(result["ok"])
        self.assertEqual([result[k] for k in ("files","total","zero","unknown")],[1,5,1,2])
        group, other = result["groups"]
        self.assertEqual(group,{"来源":ALIPAY,"交易对方":"示例超市","笔数":2,"支出":1,
                                "收入":0,"其他":1,"异常":1,"遮掩":False})
        self.assertEqual((other["收入"],other["异常"]),(1,1))
        all_data = self.count()
        self.assertEqual([all_data[k] for k in ("files","total","unknown")],[2,9,4])
        self.assertEqual(all_data["warnings"],[])
        self.assertEqual(len(all_data["groups"]),3)
        self.assertEqual({g["来源"] for g in all_data["groups"] if g["交易对方"]=="示例超市"},
                         {ALIPAY,WECHAT})
        self.assertNotIn("private-",str(all_data))
        self.assertEqual(before,self.snapshot())

    def test_only_registered_basenames_and_verified_file_contents(self):
        data = csv_bytes()
        outside = self.root/"outside.csv"
        outside.write_bytes(data)
        for name in ("../outside.csv",r"..\outside.csv",str(outside),"other.xlsx","C:outside.csv"):
            self.register(name,data)
        (self.downloads/"other.xlsx").write_bytes(data)
        self.register("changed.csv",data)
        (self.downloads/"changed.csv").write_bytes(csv_bytes("替换名称"))
        with patch("party_counts._scan") as scan:
            result=self.count()
            scan.assert_not_called()
        self.assertEqual(result["files"],0)
        self.assertTrue(result["warnings"])
        self.assertNotIn("outside",str(result))
        with self.assertRaises(ValueError):
            self.count(path=str(outside))
        with self.assertRaises(ValueError):
            self.count(batch="UNKNOWN")

    def test_masking_does_not_merge_distinct_original_names(self):
        for i, private in enumerate(("13012345678","13012345679","example@test.invalid","private-account")):
            data=csv_bytes("商户-"+private,encoding="utf-8-sig")
            name=f"{i}.csv"
            (self.downloads/name).write_bytes(data)
            self.register(name,data)
        r=self.count()
        self.assertEqual((r["files"],r["total"]),(4,20))
        self.assertNotIn("130123",str(r))
        self.assertNotIn("@test",str(r))
        self.assertNotIn("private-account",str(r))
        self.assertEqual([g["笔数"] for g in r["groups"] if g["遮掩"]],[2,2,2,2])
        self.assertTrue(r["warnings"])

    def test_reject_entire_invalid_file_without_leaking_cells(self):
        wx=xlsx_bytes(formula=True)
        (self.downloads/"sample.xlsx").write_bytes(wx)
        self.register("sample.xlsx",wx,WECHAT)
        result=self.count()
        self.assertEqual((result["files"],result["total"],result["groups"]),(0,0,[]))
        self.assertTrue(result["warnings"])
        self.assertNotIn("2+2",str(result))
