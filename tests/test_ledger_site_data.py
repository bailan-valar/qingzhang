"""Local Site adapter tests using only synthetic transactions in temporary folders."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from alipay_reader import _candidate
import ledger
from ledger_site_data import load_data
import party_drafts
from plugin_bridge import TEST_FOLDER
from sources import ALIPAY


def candidate(n, amount, suffix=""):
    return _candidate(n, {
        "交易时间": f"2025-02-{n:02d} 09:32:15", "收/支": "不计收支" if suffix else "支出",
        "交易订单号": "000000000000123456789012" + suffix,
        "交易状态": "退款成功" if suffix else "交易成功", "交易对方": "测试商店",
        "收/付款方式": "花呗", "商品说明": "退款" if suffix else "测试商品",
        "金额": amount,
    })


class SiteDataTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(ledger, "HOME", self.root/"db"))
        self.enterContext(patch.object(ledger, "VAULT", self.root/"vault"/"记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root/"local")}))
        ledger.VAULT.mkdir(parents=True)
        self.live = ledger.Ledger(None)
        self.test = ledger.Ledger(ledger.HOME/"导入测试"/TEST_FOLDER)
        for book in (self.live, self.test):
            self.assertTrue(book.home.is_relative_to(self.root))
            book.init()
            with ledger.connect(book.path, "rw") as db:
                book.attach_catalog(db, write=True)

    def snapshot(self):
        return {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def read(self):
        before = self.snapshot()
        data = load_data()
        self.assertEqual(before, self.snapshot())
        self.assertEqual(data["warnings"], [])
        json.dumps(data)
        return data

    def test_only_formal_end_of_day_anchors_signed_in_cents(self):
        day = "2025-01-05"
        anchor = {"操作": "余额", "基准日": day}
        with ledger.connect(self.live.path, "rw") as db, db:
            ledger.post(db, [
                dict(anchor, 账户="示例信用卡（1024）", 余额="-90.17"),
                dict(anchor, 账户="示例存款", 余额="1500.01"),
                dict(anchor, 账户="已清零", 余额="0"),
                {"日期": day, "类型": "支出", "金额": "60.00", "一级分类": "吃",
                 "支出用途": "个人日常支出", "账户": "示例信用卡(1024)"},
                {"日期": "2025-01-06", "类型": "还款", "金额": "50.21",
                 "转出账户": "示例存款", "转入账户": "示例信用卡(1024)"},
                {"日期": "2025-01-07", "类型": "转账", "金额": "11.30",
                 "转出账户": "示例存款", "转入账户": "未盘点账户"},
            ])
        with ledger.connect(self.test.path, "rw") as db, db:
            ledger.post(db, [dict(anchor, 账户="测试库单独账户", 余额="99.00")])
        data = self.read()
        self.assertCountEqual(data["accountBases"], [
            {"name": "示例信用卡(1024)", "date": day, "amount": -9017},
            {"name": "示例存款", "date": day, "amount": 150001},
            {"name": "已清零", "date": day, "amount": 0},
        ])
        self.assertTrue(all(type(b["amount"]) is int for b in data["accountBases"]))
        self.assertEqual([(r["kind"], r["account"], r["toAccount"]) for r in data["ledger"]], [
            ("转账", "示例存款", "未盘点账户"),
            ("还款", "示例存款", "示例信用卡(1024)"),
            ("支出", "示例信用卡(1024)", ""),
        ])

    def test_masked_accounts_never_merge_with_each_other_or_an_existing_label(self):
        names = ["first@example.org", "second@example.org", "****", "****〔1〕"]
        with ledger.connect(self.live.path, "rw") as db, db:
            ledger.post(db, [{"操作": "余额", "账户": name, "基准日": "2025-01-01", "余额": str(i)}
                             for i, name in enumerate(names)])
            ledger.post(db, [
                {"日期": "2025-01-05", "类型": "转账", "金额": "2.00",
                 "转出账户": names[0], "转入账户": names[1]},
                {"日期": "2025-01-06", "类型": "收入", "一级分类": "工资",
                 "金额": "10.00", "账户": names[1]},
            ])
        data = self.read()
        self.assertNotIn("example.org", json.dumps(data))
        balances = {b["name"]: b["amount"] for b in data["accountBases"]}
        self.assertEqual(len(balances), 4)
        self.assertEqual((balances[names[2]], balances[names[3]]), (200, 300))
        payment, transfer = data["ledger"]
        self.assertEqual(payment["account"], transfer["toAccount"])
        self.assertEqual(balances[transfer["account"]], 0)
        self.assertEqual(balances[transfer["toAccount"]], 100)

    def test_original_month_refunds_and_reimbursements_no_voided_rows(self):
        expense = {"日期": "2025-01-04", "类型": "支出", "金额": "150.99",
                   "账户": "现金", "一级分类": "吃", "支出用途": "家庭共同开支"}
        credit = {"日期": "2025-02-02", "类型": "退款", "金额": "25.80", "账户": "现金"}
        with ledger.connect(self.live.path, "rw") as db, db:
            paid, advance = ledger.post(db, [
                expense, dict(expense, 支出用途="公司代报销", 金额="211.21", 项目="示例项目"),
            ])
            ledger.post(db, [
                dict(credit, 原单=paid["id"]), dict(credit, 金额="15.20", 原单=advance["id"]),
                dict(credit, 类型="报销回款", 原单=advance["id"], 金额="125.00"),
                {"日期": "2025-02-10", "类型": "收入", "一级分类": "工资", "金额": "1,212.00",
                 "账户": "支付宝余额"},
                {"日期": "2025-02-11", "类型": "转账", "金额": "11.00",
                 "转出账户": "现金", "转入账户": "微信零钱"},
            ])
            void = ledger.post(db, [dict(expense, 金额="0.01")])[0]
            ledger.post(db, [{"操作": "撤销", "id": void["id"], "原因": "模拟撤销"}])
        data = self.read()
        self.assertEqual(data["accountBases"], [])
        rows = data["ledger"]
        by_id = {r["id"]: r for r in rows}
        self.assertEqual(len(rows), 7)
        self.assertNotIn(void["id"], by_id)
        self.assertEqual(by_id[paid["id"]]["net"], 12519)
        self.assertEqual(by_id[advance["id"]]["net"], 19601)
        self.assertEqual(by_id[advance["id"]]["outstanding"], 7101)
        self.assertEqual(sum(r["outstanding"] for r in rows), 7101)
        self.assertEqual(sum(r["net"] for r in rows if r["date"][:7] == "2025-02"), 121200)
        self.assertEqual([r["original"] for r in rows if r["kind"] == "报销回款"], [advance["id"]])
        self.assertEqual(rows[0]["account"], "现金")
        self.assertEqual(rows[0]["toAccount"], "微信零钱")
        self.assertTrue(all(r["source"] == "手动记账" and r["time"] == "" for r in rows))

    def test_separate_catalogs_with_overlapping_batches_and_linked_refund(self):
        original = candidate(1, "10.00")
        with ledger.connect(self.live.path, "rw") as db, db:
            self.live.attach_catalog(db, write=True)
            ledger.stage(db, "a"*64, [original], source=ALIPAY)
            ledger.decide(db, [{"编号": 1, "操作": "通过", "说明": "已核对",
                                "分录": [{"类型": "支出", "金额": "10.00", "账户": "花呗",
                                        "一级分类": "吃", "支出用途": "家庭共同开支"}]}])
        with ledger.connect(self.test.path, "rw") as db, db:
            self.test.attach_catalog(db, write=True)
            ledger.stage(db, "a"*64, [original], source=ALIPAY)
            zero = candidate(4, "0.00")
            zero["trade_no"] += "-zero"
            ledger.stage(db, "b"*64, [dict(original, row_no=2), candidate(3, "8.01", "_A"), zero],
                         source=ALIPAY)
            ledger.refund_links.link(db, "ALI-0002", [{"退款编号": 2, "原单编号": 1}])
            party_drafts.save(db, [1], {"性质":"支出","一级分类":"吃","支出用途":"个人日常支出"})
        data = self.read()
        self.assertEqual(len(data["ledger"]), 1)
        self.assertEqual(len(data["imports"]), 4)
        batches = {(b["scope"], b["id"]): b for b in data["batches"]}
        self.assertEqual(len(batches), 3)
        batch = batches["test", "ALI-0002"]
        self.assertEqual((batch["total"], batch["added"], batch["ids"]), (3, 2, [1, 2, 3]))
        imports = {(r["scope"], r["id"]): r for r in data["imports"]}
        self.assertEqual(imports["live", 1]["posted"], [data["ledger"][0]["id"]])
        self.assertEqual(imports["test", 1]["posted"], [])
        self.assertEqual(imports["test", 1]["status"], "待审核")
        self.assertEqual(imports["test", 1]["batch"], "ALI-0001")
        self.assertEqual(imports["test", 1]["row"], 1)
        self.assertIn("个人日常支出", imports["test", 1]["suggestion"])
        self.assertEqual(imports["test", 1]["links"], [2])
        self.assertEqual(imports["test", 2]["links"], [1])
        self.assertEqual(imports["test", 2]["amount"], 801)
        self.assertEqual(imports["test", 2]["state"], "退款成功")
        self.assertEqual(imports["test", 3]["amount"], 0)

    def test_private_identifiers_are_masked_in_memo_product_and_flags(self):
        memo = "停车 浙-AXX1234 138 1234 5678 订单号:ABCDE123"
        with ledger.connect(self.live.path, "rw") as db, db:
            ledger.post(db, [{"日期":"2025-01-11","类型":"支出","账户":"示例银行储蓄卡(1234)",
                              "一级分类":"出行","支出用途":"个人日常支出","金额":"1.23",
                              "商户":"wxid_fixture","备注":memo}])
        with ledger.connect(self.test.path, "rw") as db, db:
            self.test.attach_catalog(db, write=True)
            ledger.stage(db, "a"*64, [{
                "row_no": 7, "trade_no": "someOrder", "at": "2025-01-11 15:27:58",
                "direction":"支出", "amount_cents":123, "summary":"模拟", "issues":[memo],
                "raw":{"支付方式":"零钱","交易对方":"fake@example.org","商品":"浙A12345 someOrder",
                       "当前状态":"支付成功","交易单号":"不得展示","备注":memo},
                "proposal":[],
            }])
        data = self.read()
        self.assertEqual(data["imports"][0]["time"], "15:27:58")
        self.assertEqual(data["imports"][0]["state"], "支付成功")
        self.assertEqual(data["ledger"][0]["account"], "示例银行储蓄卡(1234)")
        serialized = json.dumps(data, ensure_ascii=False)
        for private in ("AXX1234", "浙A12345", "138 1234", "ABCDE123", "someOrder", "不得展示",
                        "wxid_fixture", "fake@example.org"):
            self.assertNotIn(private, serialized)

    def test_absent_test_catalog_is_not_created_or_substituted(self):
        self.test.catalog.unlink()
        before = self.snapshot()
        data = load_data()
        self.assertEqual(before, self.snapshot())
        self.assertEqual(len(data["warnings"]), 1)
        self.assertIn("测试", data["warnings"][0])
        self.assertNotIn(str(self.root), data["warnings"][0])
