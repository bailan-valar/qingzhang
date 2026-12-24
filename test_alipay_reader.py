"""In-memory Alipay CSV fixtures only."""
from hashlib import sha256
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from alipay_reader import read_alipay


HEADER = ("导出说明\n\n交易时间,交易分类,交易对方,对方账号,商品说明,收/支,"
          "金额(元),收/付款方式,交易状态,交易订单号,商家订单号,备注,\n")


def row(order="000123456789012345678", kind="餐饮美食", status="交易成功", direction="支出"):
    return (f'2025-06-25 10:30:04,{kind},示例商家,示例账户,"套餐,饮品",{direction},'
            f'"1,001.20",余额宝,{status},{order}\t,示例商家单号,,\r\n')


class AlipayReaderTests(TestCase):
    def parsed(self, rows, limit=10, encoding="utf-8"):
        payload = (HEADER + rows).encode(encoding)
        with patch.object(Path, "read_bytes", return_value=payload):
            fingerprint, entries = read_alipay(Path("sample.csv"), limit)
        self.assertEqual(fingerprint, sha256(payload).hexdigest())
        return entries

    def test_order_and_encoding(self):
        for encoding in ("utf-8", "utf-8-sig", "gbk", "gb18030"):
            with self.subTest(encoding=encoding):
                item, = self.parsed(row() + row(order=""), 1, encoding)
                self.assertEqual(item["trade_no"], "000123456789012345678")
                self.assertEqual((item["row_no"], item["sheet"], item["amount_cents"]), (4, "CSV", 100120))
                self.assertEqual(item["raw"]["商品说明"], "套餐,饮品")
                self.assertEqual(item["proposal"], [{"类型": "支出", "金额": "1001.20",
                    "一级分类": "吃", "二级分类": "餐饮外卖", "账户": "余额宝",
                    "商户":"示例商家", "备注":"套餐,饮品"}])
                self.assertFalse(item["issues"])
                self.assertNotIn("对方账号", item["raw"])
                self.assertNotIn("商家订单号", item["raw"])
                self.assertNotIn("交易订单号", item["raw"])

    def test_card_and_details_are_consistent_without_assuming_purpose(self):
        from wechat_reader import _candidate
        card = "示例银行储蓄卡（1234）"
        ali, = self.parsed(row().replace("余额宝", card))
        wx = _candidate(2, {"交易时间":"2025-06-25 10:30:04","交易单号":"sample",
                            "交易类型":"商户消费","交易对方":"蜜雪冰城","商品":"饮品",
                            "当前状态":"支付成功","金额(元)":"20","收/支":"支出",
                            "支付方式":"示例银行储蓄卡(1234)"})
        for item in (wx,ali):
            suggestion, = item["proposal"]
            self.assertEqual(suggestion["账户"],"示例银行储蓄卡(1234)")
            self.assertTrue(suggestion["商户"] and suggestion["备注"])
            self.assertNotIn("支出用途",suggestion)

    def test_unclear_transactions_are_retained_for_review(self):
        entries = self.parsed(row("01", status="交易关闭") + row("02", kind="转账") +
                              row("03", direction="不计收支") + row("04", status="退款成功") +
                              row("05", kind="其他"))
        self.assertEqual([r["trade_no"] for r in entries], ["01","02","03","04","05"])
        for item in entries:
            self.assertTrue(item["issues"])
            self.assertEqual(item["proposal"], [])
            self.assertNotIn("示例商家", str(item["issues"]) + item["summary"])

    def test_missing_order_stops_before_duplicates_are_created(self):
        with self.assertRaisesRegex(ValueError, "第 4 行"):
            self.parsed(row(order=""))

    def test_zero_is_only_a_statement_row(self):
        item, = self.parsed(row().replace('"1,001.20"', '0.00'))
        self.assertEqual((item["amount_cents"],item["direction"],item["proposal"]), (0,"支出",[]))
        self.assertIn("不可入账", item["issues"][0])
        for invalid in ("-1", "0.001", "0.000", ""):
            with self.assertRaises(ValueError):
                self.parsed(row().replace('"1,001.20"', invalid))

    def test_specific_rows_do_not_become_transfers_or_eating_out(self):
        cases = [
            ("充值缴费", "社保费缴纳", "支出", "社保缴费"),
            ("投资理财", "基金-收益发放", "不计收支", "理财收益发放"),
            ("餐饮美食", "鲜牛奶等4类商品", "支出", "多类商品合购"),
        ]
        for kind, product, direction, summary in cases:
            with self.subTest(kind=kind):
                item, = self.parsed(row(kind=kind, direction=direction).replace("套餐,饮品", product))
                self.assertEqual((item["summary"], item["direction"]), (summary, direction))
                self.assertTrue(item["issues"])
                self.assertFalse(item["proposal"])

    def test_explicit_expense_category_never_assigns_purpose_or_overrides_status(self):
        for kind, product, sub in [("保险", "每月保费", "保险"), ("爱车养车", "停车缴费", "停车")]:
            with self.subTest(kind=kind):
                payment = row(kind=kind).replace("套餐,饮品", product)
                entry, = self.parsed(payment)
                proposal, = entry["proposal"]
                self.assertEqual(proposal["二级分类"], sub)
                self.assertNotIn("支出用途", proposal)
                pending, = self.parsed(payment.replace("交易成功", "等待确认收货"))
                self.assertFalse(pending["proposal"])
                self.assertIn("等待确认收货", pending["issues"][0])
                refund, = self.parsed(payment.replace("交易成功", "退款成功"))
                self.assertFalse(refund["proposal"])
                self.assertEqual(refund["summary"], "支付宝退款")
