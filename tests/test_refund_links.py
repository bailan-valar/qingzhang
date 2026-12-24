"""Cross-batch Alipay refunds using only generated rows and a disposable ledger."""
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import ledger
import plugin_bridge as bridge
from alipay_reader import _candidate
from review_queue import stage
from sources import ALIPAY


def entry(n, original, amount, suffix="", status=None, account="花呗"):
    refund = bool(suffix)
    return _candidate(n, {
        "交易时间": ("2025-02-02" if refund else "2025-01-20") + f" 10:20:{n:02d}",
        "交易订单号": f"{original:028d}" + suffix,
        "交易对方": "模拟商店", "商品说明": "退款-模拟商品" if refund else "模拟商品",
        "交易分类": "退款" if refund else "日用百货", "收/付款方式": account,
        "交易状态": status or ("退款成功" if refund else "交易成功"),
        "收/支": "不计收支" if refund else "支出", "金额": amount,
    })


class RefundLinkTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(ledger, "HOME", root/"db"))
        self.enterContext(patch.object(ledger, "VAULT", root/"vault"/"记账"))
        ledger.VAULT.mkdir(parents=True)
        self.book = bridge._book("test")
        self.assertTrue(self.book.home.is_relative_to(root))
        self.book.init()
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)
            with db:
                stage(db, "a"*64, [
                    entry(1, 1, "10.00"), entry(2, 2, "20.00"),
                    entry(3, 3, "15.00", status="交易关闭"),
                ], source=ALIPAY)
                stage(db, "b"*64, [
                    entry(4, 1, "4.00", "_A"), entry(5, 1, "6.00", "*B"),
                    entry(6, 2, "3.00", "_C", account="花呗&优惠券"),
                    entry(7, 1, "0.01", "_D"), entry(8, 3, "2.00", "_E"),
                    entry(9, 2, "1.00", "_F", status="退款失败"),
                    entry(10, 2, "2.00", "99"),
                ], source=ALIPAY)

    def link(self, *pairs, batch="ALI-0002"):
        args = SimpleNamespace(command="link-refunds", batch=batch)
        data = [{"退款编号":r, "原单编号":p} for r,p in pairs]
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)
            with db:
                db.execute("BEGIN IMMEDIATE")
                return ledger.apply_request(db, args, data, True)["新增关联"]

    def cards(self):
        result = bridge.handle({"op":"parties", "scope":"test"})
        self.assertTrue(result["ok"], result.get("error"))
        return {r["编号"]: r for r in result["items"]}

    def test_bidirectional_links_without_posting_or_duplicate_refunds(self):
        pairs = [(4,1), (5,1), (6,2)]
        before = self.cards()
        self.assertEqual(self.link(*pairs), 3)
        self.assertEqual(self.link(*pairs), 0)
        cards = self.cards()
        self.assertCountEqual([r["编号"] for r in cards[1]["关联退款"]], [4,5])
        self.assertEqual([r["编号"] for r in cards[2]["关联退款"]], [6])
        for refund, original in pairs:
            card = cards[refund]
            for key in ("编号", "批次", "日期", "金额", "状态", "已记编号"):
                self.assertEqual(card["关联原单"][key], before[original][key])
            self.assertEqual(card["草稿"]["性质"], "退款")
            self.assertEqual(card["草稿"]["原单审核编号"], original)
            self.assertTrue(card["单独核对"])
            self.assertEqual(card["原始"], before[refund]["原始"])
        self.assertEqual(cards[4]["草稿"]["账户"], "花呗")
        self.assertFalse(cards[6]["草稿"].get("账户"))
        self.assertTrue(all(r["状态"]=="待审核" and not r["已记编号"] for r in cards.values()))
        clear = {"op":"draft", "scope":"test", "batch":"ALI-0002", "draft":None,
                 "rows":[{"编号":4, "版本":cards[4]["版本"]}]}
        self.assertFalse(bridge.handle(clear)["ok"])
        self.assertEqual(self.cards(), cards)
        with ledger.connect(self.book.path) as db:
            self.assertFalse(ledger.snapshot(db)[0])

    def test_wrong_order_status_batch_or_total_rejected_atomically(self):
        before = self.cards()
        for pairs in ([(4,1),(4,1)], [(4,2)], [(8,3)], [(9,2)], [(10,2)], [(4,1),(5,1),(7,1)]):
            with self.subTest(pairs=pairs), self.assertRaises(ValueError):
                self.link(*pairs)
        with self.assertRaises(ValueError):
            self.link((4,1), batch="ALI-0001")
        self.assertEqual(self.cards(), before)
        self.link((4,1), (5,1))
        with self.assertRaises(ValueError):
            self.link((7,1))

    def test_linked_purchase_can_be_classified_without_posting_or_changing_refund(self):
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)
            with db:
                stage(db, "c"*64, [entry(11, 4, "42.00", account="花呗&优惠券"),
                                    entry(12, 4, "2.50", "_A")], source=ALIPAY)
        self.link((4,1), (5,1))
        self.link((12,11), batch="ALI-0003")
        before = self.cards()
        draft = {"性质":"支出", "支出用途":"个人日常支出", "一级分类":"工作",
                 "二级分类":"软件订阅", "项目":"示例项目", "说明":"用途已核实，保留退款核对。"}
        for key in (1,11):
            card = before[key]
            request = {"op":"review-hint", "scope":"test", "batch":card["批次"],
                       "rows":[{"编号":key, "版本":card["版本"]}]}
            for invalid in (dict(draft,账户="花呗"), dict(draft,金额="1.00"),
                            dict(draft,支出用途=""), {"性质":"转账","说明":"测试"}):
                self.assertFalse(bridge.handle({**request,"draft":invalid})["ok"])
            self.assertTrue(bridge.handle({**request,"draft":draft})["ok"])
            updated = self.cards()[key]
            self.assertEqual(updated["草稿"],draft)
            for name in ("金额","原始","单独核对","疑点","关联退款","状态","已记编号"):
                self.assertEqual(updated[name],card[name])
            self.assertTrue(updated["单独核对"] and updated["批审限制"])
            preview = {**request, "op":"group-preview","rows":[{"编号":key,"版本":updated["版本"]}]}
            self.assertFalse(bridge.handle(preview)["ok"])
        now = self.cards()
        for key in (4,5,6,12):
            self.assertEqual(before[key],now[key])

    def test_refund_must_post_against_the_exact_approved_expense(self):
        self.link((4,1), (5,1))
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)

            def post(key, **line):
                decision = {"编号":key, "操作":"通过", "说明":"已核对", "分录":[{"账户":"花呗", **line}]}
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    return ledger.decide(db, [decision])[0]["已记编号"][0]

            expense = {"类型":"支出", "支出用途":"家庭共同开支", "一级分类":"日用购物"}
            other = post(2, 金额="20.00", **expense)
            with self.assertRaises(ValueError):
                post(4, 类型="退款", 金额="4.00", 原单=other)
            with self.assertRaises(ValueError):
                post(1, 类型="收入", 金额="10.00", 一级分类="其他收入")
            original = post(1, 金额="10.00", **expense)
            self.assertEqual(self.cards()[4]["关联原单"]["已记编号"], [original])
            with self.assertRaises(ValueError):
                post(4, 类型="退款", 金额="4.00", 原单=other)
            with self.assertRaises(ValueError):
                post(4, 类型="收入", 金额="4.00", 一级分类="其他收入")
            post(4, 类型="退款", 金额="4.00")
            post(5, 类型="退款", 金额="6.00", 原单=original)
            rows, months, *_ = ledger.snapshot(db)
            self.assertEqual([r["原单"] for r in rows.values() if r["类型"]=="退款"], [original]*2)
            self.assertEqual(months["2025-01"]["净支出"], Decimal("20.00"))
            self.assertEqual(months["2025-02"]["收入"], 0)
