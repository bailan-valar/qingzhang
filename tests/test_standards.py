"""Posting, corrections and reconciliation with in-memory, synthetic records."""
from decimal import Decimal
from pathlib import Path
import sqlite3
import unittest

from storage import post, snapshot


EXPENSE = {"日期": "2025-03-15", "类型": "支出", "金额": "100", "一级分类": "吃",
           "支出用途": "个人日常支出", "账户": "微信零钱"}
ADVANCE = {**EXPENSE, "支出用途": "公司代报销", "备注": "测试工作餐"}
PAYBACK = {"日期": "2025-04-09", "类型": "报销回款", "金额": "40.25", "账户": "测试卡(0001)"}
REFUND = {"日期": "2025-04-06", "类型": "退款", "金额": "10.15", "账户": "支付宝余额"}


class LedgerStandardsTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript((Path(__file__).resolve().parent.parent / "schema.sql").read_text(encoding="utf-8"))

    def save(self, *items):
        with self.db:
            changes = post(self.db, list(items))
            snapshot(self.db)  # Validate related rows before committing, as in the CLI.
        return changes

    def reject(self, *items):
        before = snapshot(self.db)
        with self.assertRaises((ValueError, sqlite3.IntegrityError)):
            self.save(*items)
        self.assertEqual(snapshot(self.db), before)

    def test_expense_and_income_have_distinct_required_fields_on_edit(self):
        self.reject({k: v for k, v in EXPENSE.items() if k != "支出用途"})
        self.reject({**EXPENSE, "支出用途": "娱乐文化"})
        self.reject({**EXPENSE, "账户": "支付宝"})
        self.reject({"类型": "收入", "日期": "2025-03-15", "一级分类": "工资", "金额": "1"})
        key = self.save(EXPENSE)[0]["id"]
        edit = {"操作": "更正", "id": key}
        self.reject({**edit, "账户": "—"})
        self.save({**edit, "类型": "收入", "一级分类": "工资"})
        rows, months, *_ = snapshot(self.db)
        self.assertNotIn("支出用途", rows[key])
        self.assertEqual(months["2025-03"]["收入"], 100)
        self.assertEqual(months["2025-03"]["净支出"], 0)
        self.reject({**edit, "类型": "支出", "一级分类": "吃"})
        self.save({**edit, "类型": "支出", "一级分类": "吃", "支出用途": "家庭共同开支"})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(rows[key]["支出用途"], "家庭共同开支")
        self.assertEqual(months["2025-03"]["按用途"]["家庭共同开支"], 100)
        self.assertEqual(months["2025-03"]["账户变动"], {"微信零钱": -100})

    def test_transfers_need_distinct_accounts_and_preserve_both_sides(self):
        transfer = {"日期": "2025-03-18", "金额": "30"}
        for kind in ("转账", "还款"):
            for fields in ({}, {"转出账户": "微信零钱"}, {"转入账户": "花呗"},
                           {"转出账户": "微信", "转入账户": "花呗"},
                           {"转出账户": "微信零钱", "转入账户": "支付宝"},
                           {"转出账户": " 现金 ", "转入账户": "现金"},
                           {"转出账户": "测试卡（0001）", "转入账户": "测试卡(0001)"}):
                with self.subTest(kind=kind, fields=fields):
                    self.reject({**transfer, "类型": kind, **fields})
        outgoing = {**transfer, "类型": "转账", "转出账户": "微信零钱", "转入账户": "测试卡（0001）"}
        repayment = {**transfer, "类型": "还款", "转出账户": "测试卡(0001)", "转入账户": "花呗"}
        self.save(outgoing, repayment)
        rows, months, *_ = snapshot(self.db)
        self.assertEqual([r["类型"] for r in rows.values()], ["转账", "还款"])
        month = months["2025-03"]
        self.assertEqual(month["收支笔数"], 0)
        self.assertEqual(month["账户变动"], {"微信零钱": -30, "测试卡(0001)": 0, "花呗": 30})
        self.reject({**outgoing, "日期": "2025-03-19"})

    def test_refund_follows_the_corrected_purpose_and_actual_receiving_account(self):
        key = self.save(EXPENSE)[0]["id"]
        self.reject({**PAYBACK, "原单": key})
        self.save({**REFUND, "原单": key})
        self.save({"操作": "更正", "id": key, "支出用途": "fucking money"})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(len(rows), 2)
        self.assertEqual(months["2025-03"]["按用途"]["fucking money"], Decimal("89.85"))
        self.assertEqual(months["2025-03"]["账户变动"], {"微信零钱": -100})
        self.assertEqual(months["2025-04"]["账户变动"], {"支付宝余额": Decimal("10.15")})
        self.assertEqual(months["2025-04"]["收入"], 0)
        self.reject({"操作": "撤销", "id": key})

    def test_partial_reimbursements_and_refunds_reconcile_by_original_month(self):
        self.save({"操作": "余额", "账户": "测试卡（0001）", "基准日": "2025-02-28", "余额": "50"})
        key = self.save(ADVANCE)[0]["id"]
        for purpose, amount in (("个人日常支出", 1), ("家庭共同开支", 2), ("fucking money", 3)):
            self.save({**EXPENSE, "支出用途": purpose, "金额": amount})
        self.save({**REFUND, "原单": key}, {**PAYBACK, "原单": key})
        rows, months, _, balances = snapshot(self.db)
        march = months["2025-03"]
        self.assertEqual((march["公司垫付"], march["垫付退款"], march["已报销"], march["待报销"]),
                         (100, Decimal("10.15"), Decimal("40.25"), Decimal("49.60")))
        self.assertEqual(march["按用途"], {"公司代报销": Decimal("89.85"), "个人日常支出": 1,
                                          "家庭共同开支": 2, "fucking money": 3})
        self.assertEqual((march["净支出"], march["结余"], march["收支笔数"]), (6, -6, 3))
        self.assertEqual(march["账户变动"], {"微信零钱": -106})
        self.assertEqual(months["2025-04"]["账户变动"],
                         {"支付宝余额": Decimal("10.15"), "测试卡(0001)": Decimal("40.25")})
        self.assertEqual(balances["测试卡(0001)"][2], Decimal("90.25"))
        self.assertEqual([r["原单"] for r in rows.values() if r["类型"] in ("退款", "报销回款")], [key, key])
        self.save({**PAYBACK, "原单": key, "日期": "2025-05-01", "金额": "49.60"})
        _, months, _, balances = snapshot(self.db)
        self.assertEqual(months["2025-03"]["待报销"], 0)
        self.assertEqual(months["2025-03"]["已报销"], Decimal("89.85"))
        self.assertEqual(months["2025-03"]["按用途"]["公司代报销"], Decimal("89.85"))
        self.assertEqual(balances["测试卡(0001)"][2], Decimal("139.85"))
        for month in ("2025-04", "2025-05"):
            self.assertEqual((months[month]["收入"], months[month]["净支出"], months[month]["待报销"]),
                             (0, 0, 0))

    def test_invalid_settlements_and_edits_roll_back(self):
        key = self.save(ADVANCE)[0]["id"]
        for payment in (REFUND, PAYBACK):
            with self.subTest(kind=payment["类型"]):
                self.reject(payment)
                self.reject({**payment, "原单": "b202503-999"})
                self.reject({**payment, "原单": key, "日期": "2025-03-14"})
                self.reject({**payment, "原单": key, "账户": "待确认"})
        returned = self.save({**PAYBACK, "原单": key})[0]["id"]
        for payment in (REFUND, PAYBACK):
            self.reject({**payment, "原单": key, "金额": "59.76"})
        self.reject({"操作": "更正", "id": key, "金额": "40.24"})
        self.reject({"操作": "更正", "id": key, "支出用途": "个人日常支出"})
        self.reject({"操作": "撤销", "id": key})
        self.save({"操作": "撤销", "id": returned})
        self.assertEqual(snapshot(self.db)[1]["2025-03"]["待报销"], 100)
        self.save({"操作": "撤销", "id": key})
        self.assertEqual(snapshot(self.db)[0], {})
