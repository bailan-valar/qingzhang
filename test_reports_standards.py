"""Pure report checks with synthetic entries. No database or file operations."""
import unittest
from decimal import Decimal

from accounting import calculate, EMPTY, PURPOSES
from reports import render


def pages(*records, budgets=None):
    rows = {r["id"]: {"日期": "2025-04-05", "时间": "09:10", "项目": EMPTY, **r} for r in records}
    return render(rows, calculate(rows), "2025-05-01", budgets or {}, {})


class ReportStandardsTest(unittest.TestCase):
    def test_expense_purpose_is_separate_from_category_and_follows_refund(self):
        notes = pages(
            {"id": "e1", "类型": "支出", "金额": "20", "账户": "零钱", "一级分类": "吃",
             "支出用途": "家庭共同开支", "备注": "早餐"},
            {"id": "e2", "类型": "支出", "金额": "15", "账户": "零钱", "一级分类": "吃",
             "支出用途": "个人日常支出", "备注": "工作餐"},
            {"id": "r1", "类型": "退款", "金额": "5", "日期": "2025-05-01", "账户": "余额宝", "原单": "e1"},
        )
        april = notes["月度账单/2025-04.md"]
        may = notes["月度账单/2025-05.md"]
        for where in (april, notes["年度报告/2025.md"], notes["消费分析.md"]):
            for purpose in PURPOSES[1:]:
                self.assertIn(f"| {purpose} |", where)
            self.assertIn("| 个人日常支出 | 15.00 | 50.0% |", where)
            self.assertIn("| 家庭共同开支 | 15.00 | 50.0% |", where)
            self.assertIn("| 吃 | 30.00 | 100.0% |", where)
        self.assertIn("| 家庭共同开支 | 早餐 | 吃 | 20.00 | 5.00 | 15.00 | 零钱 |", april)
        self.assertIn("| 零钱 | 0.00 | 35.00 | -35.00 |", april)
        self.assertIn("| e1 | 家庭共同开支 | 5.00 | 余额宝 |", may)
        self.assertIn("| 余额宝 | 5.00 | 0.00 | 5.00 |", may)

    def test_company_advance_and_later_credits_are_separate_from_personal_spend(self):
        notes = pages(
            {"id": "a1", "类型": "支出", "支出用途": "公司代报销", "项目": "测试",
             "金额": "90", "一级分类": "出行", "账户": "卡"},
            {"id": "e2", "类型": "支出", "支出用途": "fucking money", "项目": "测试",
             "金额": "10", "一级分类": "吃", "账户": "卡"},
            {"id": "r1", "类型": "退款", "原单": "a1", "日期": "2025-05-01", "金额": "5", "账户": "卡"},
            {"id": "c1", "类型": "报销回款", "原单": "a1", "日期": "2025-05-01", "金额": "60", "账户": "零钱"},
            budgets={"2025-04": Decimal(30)},
        )
        april = notes["月度账单/2025-04.md"]
        may = notes["月度账单/2025-05.md"]
        for where in (april, notes["年度报告/2025.md"], notes["消费分析.md"]):
            self.assertIn("| 90.00 | 5.00 | 85.00 | 60.00 | 25.00 |", where)
            self.assertIn("| fucking money | 10.00 | 100.0% |", where)
        self.assertIn("已用 10.00 元，剩余 20.00 元", april)
        self.assertIn("| 0.00 | 10.00 | -10.00 | 1 |", april)
        self.assertIn("| 卡 | 0.00 | 100.00 | -100.00 |", april)
        self.assertIn("报销回款 c1", april)
        self.assertIn("退款 r1", april)
        self.assertIn("本月报销回款 · 实际到账 60.00 元", may)
        self.assertIn("| a1 | 公司代报销 | 60.00 | 零钱 |", may)
        self.assertIn("| 0.00 | 0.00 | 0.00 | 0 |", may)
        self.assertIn("| 零钱 | 60.00 | 0.00 | 60.00 |", may)
        self.assertIn("| 测试 | 0.00 | 10.00 | 吃 10.00 | 85.00 | 25.00 |", notes["专项账单/专项账单.md"])
        self.assertIn("报销回款 c1", notes["消费分析.md"])

    def test_same_id_on_two_accounts_without_income_or_expense(self):
        notes = pages(
            {"id": "t1", "类型": "转账", "金额": "200", "转出账户": "零钱", "转入账户": "卡", "来源": "微信导入"},
            {"id": "t2", "类型": "还款", "金额": "200", "转出账户": "卡", "转入账户": "花呗"},
        )
        month = notes["月度账单/2025-04.md"]
        self.assertIn("| 0.00 | 0.00 | 0.00 | 0 |", month)
        self.assertIn("| 转账 | 零钱 | 卡 | 200.00 | — | 微信导入 | t1 |", month)
        detail = month.split("## 逐笔对账", 1)[1]
        self.assertIn("| 转账 | -200.00 | 卡 | — | — | 微信导入 | t1 |", detail)
        self.assertIn("| 转账 | +200.00 | 零钱 | — | — | 微信导入 | t1 |", detail)
        self.assertEqual(detail.count("| t2 |"), 2)
        for where in (month, notes["账户管理.md"]):
            self.assertIn("| 卡 | 200.00 | 200.00 | 0.00 |", where)

    def test_incomplete_legacy_details_remain_visible(self):
        notes = pages({"id": "e1", "类型": "支出", "一级分类": "吃", "金额": "12", "账户": EMPTY})
        self.assertIn("历史流水待补充", notes["个人账本.md"])
        month = notes["月度账单/2025-04.md"]
        self.assertIn("| e1 | 2025-04-05 | 支出 | 支出用途、账户 |", month)
        self.assertIn("| 待补充 | 12.00 | 100.0% |", month)
        self.assertIn("| 待补充账户 | 0.00 | 12.00 | -12.00 |", month)
