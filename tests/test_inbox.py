"""Review-queue behavior on synthetic, in-memory ledgers only."""
from decimal import Decimal
import hashlib
from pathlib import Path
import sqlite3
import unittest

from review_queue import counts, decide, inbox, review_page, stage
from storage import post, snapshot


def entry(n, *, issues=()):
    amount = 1233 + n
    return {
        "row_no": 18 + n, "at": f"2025-01-01 11:15:{n:02d}", "direction": "支出",
        "amount_cents": amount, "trade_no": f"test-{n}", "summary": "模拟账单",
        "raw": {}, "issues": list(issues),
        "proposal": [{"类型": "支出", "一级分类": "吃", "金额": f"{amount // 100}.{amount % 100:02d}",
                      "支出用途": "个人日常支出", "账户": "零钱"}],
    }


class InboxTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript((Path(__file__).resolve().parent.parent / "schema.sql").read_text(encoding="utf-8"))

    def load(self, entries, source=b"sample"):
        with self.db:
            stage(self.db, hashlib.sha256(source).hexdigest(), entries)

    def statuses(self):
        return {item["编号"]: item["状态"] for item in inbox(self.db)}

    def test_zero_migration_keeps_links_and_rejects_posting(self):
        from review_queue import begin_zero_import
        from sources import ALIPAY
        self.load([entry(1)])
        self.db.execute("PRAGMA imports.user_version=1")
        item = dict(entry(2), amount_cents=0, issues=["零元记录"], proposal=[])
        before = [tuple(r) for r in self.db.execute("SELECT * FROM imports.review_items")]
        for preview in (True, False):
            begin_zero_import(self.db, preview=preview)
            stage(self.db, 'b'*64, [item], source=ALIPAY)
            self.assertFalse(self.db.execute("PRAGMA imports.foreign_key_check").fetchall())
            self.assertEqual(tuple(self.db.execute("SELECT * FROM imports.review_items WHERE id=1").fetchone()), before[0])
            if preview:
                self.db.rollback()
                self.assertEqual(self.db.execute("PRAGMA imports.user_version").fetchone()[0],1)
                self.assertEqual(len(inbox(self.db)),1)
            else:
                self.db.commit()
            self.db.execute("PRAGMA foreign_keys=ON")
        self.assertEqual(inbox(self.db)[1]["金额"], "0.00")
        self.assertFalse(inbox(self.db)[1]["待补字段"])
        self.assertIn("零元记录", review_page(inbox(self.db)))
        with self.assertRaisesRegex(ValueError, "零元"):
            self.review({"编号":2,"操作":"通过","说明":"已核实"})
        self.assertEqual(self.statuses()[2], "待审核")
        self.review({"编号":2,"操作":"排除","说明":"未扣款"})
        self.assertEqual(self.statuses()[2], "已排除")

    def review(self, *actions):
        with self.db:
            decide(self.db, list(actions))

    def test_pending_is_separate_from_flags_and_visible_only_in_inbox(self):
        entries = [entry(1), entry(2, issues=["用途不明"])]
        self.load(entries)
        self.load(entries, source=b"another-export")
        self.assertEqual(self.statuses(), {1: "待审核", 2: "待审核"})
        flags = {r["编号"]: r["疑点"] for r in inbox(self.db)}
        self.assertEqual(flags[1], [])
        self.assertIn("用途不明", flags[2])
        self.assertEqual(snapshot(self.db)[:2], ({}, {}))

    def test_tentative_purpose_is_only_a_draft_note(self):
        import party_drafts
        payment = entry(1)
        payment["proposal"][0].pop("支出用途")
        self.load([payment])
        with self.db:
            party_drafts.save(self.db, [1], {"性质":"支出", "说明":"可能是公司代报销"})
        items = inbox(self.db)
        self.assertEqual(items[0]["待补字段"], ["支出用途"])
        self.assertIn("用途待核实 / 可能是公司代报销", review_page(items, True))
        with self.assertRaises(ValueError):
            self.review({"编号":1,"操作":"通过"})
        self.assertEqual(self.statuses(), {1:"待审核"})
        self.assertFalse(snapshot(self.db)[0])

    def test_partial_review_and_repeated_decision(self):
        self.load([entry(1), entry(2, issues=["代付待核对"]), entry(3)])
        self.review({"编号": 1, "操作": "通过"}, {"编号": 2, "操作": "排除", "说明": "代收代付"})
        self.assertEqual(self.statuses(), {1: "已入账", 2: "已排除", 3: "待审核"})
        with self.assertRaises(ValueError):
            self.review({"编号": 1, "操作": "通过"})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(len(rows), 1)
        self.assertEqual(months["2025-01"]["净支出"], Decimal("12.34"))

    def test_flag_needs_explanation_and_amount_must_reconcile(self):
        self.load([entry(1, issues=["商品缺失"])])
        action = {"操作": "通过", "编号": 1}
        with self.assertRaises(ValueError):
            self.review(action)
        action["说明"] = "用户确认为药费"
        item = {"类型": "支出", "一级分类": "健康", "金额": "12.35",
                "支出用途": "家庭共同开支", "账户": "零钱"}
        with self.assertRaises(ValueError):
            self.review({**action, "分录": [item]})
        self.assertEqual(self.statuses(), {1: "待审核"})
        self.assertFalse(snapshot(self.db)[0])
        self.review({**action, "分录": [{**item, "金额": "12.34"}]})
        self.assertEqual(snapshot(self.db)[1]["2025-01"]["按分类"], {"健康": Decimal("12.34")})

    def test_withdrawal_posts_principal_and_fee_once(self):
        parts = [{"类型": "转账", "转出账户": "零钱", "转入账户": "储蓄卡", "金额": "100.00"},
                 {"类型": "支出", "账户": "零钱", "一级分类": "金融费用", "二级分类": "手续费", "金额": "0.10"}]
        self.load([{**entry(1, issues=["若原金额已含 0.10 元服务费，请核对银行卡实际到账是否为 100.00 元。"]),
                    "direction": "不计收支", "summary": "零钱提现", "amount_cents": 10010, "proposal": parts}])
        page = review_page(inbox(self.db))
        for phrase in ("预计到账 100.00 元", "零钱 → 储蓄卡", "用途待补", "需说明"):
            self.assertIn(phrase, page)
        action = {"编号": 1, "操作": "通过", "支出用途": "个人日常支出"}
        with self.assertRaisesRegex(ValueError, "核实结果"):
            self.review(action)
        self.review({**action, "说明": "确认到账 100 元，另有 0.10 元手续费"})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(len(rows), 2)
        self.assertEqual(self.statuses(), {1: "已入账"})
        self.assertEqual({r["来源"] for r in rows.values()}, {"微信导入"})
        self.assertEqual(months["2025-01"]["净支出"], Decimal("0.10"))
        self.assertEqual(months["2025-01"]["按用途"], {"个人日常支出": Decimal("0.10")})
        self.assertEqual(months["2025-01"]["账户变动"],
                         {"零钱": Decimal("-100.10"), "储蓄卡": Decimal("100.00")})

    def test_missing_details_are_dynamic_and_can_be_filled_without_extra_note(self):
        meal, unknown = entry(1), entry(2)
        del meal["proposal"][0]["支出用途"]
        del unknown["proposal"][0]["支出用途"]
        del unknown["proposal"][0]["账户"]
        self.load([meal, unknown])
        items = inbox(self.db)
        self.assertEqual(counts(items)["其中有疑点"], 2)
        self.assertEqual(items[0]["待补字段"], ["支出用途"])
        self.assertCountEqual(items[1]["待补字段"], ["支出用途", "账户"])
        self.assertFalse(any(r["需说明"] for r in items))
        self.assertIn("请补齐或核对支出用途", review_page(items))
        self.assertEqual(self.db.execute("SELECT issues_json FROM imports.review_items WHERE id=1").fetchone()[0], "[]")
        approve = {"编号": 1, "操作": "通过", "支出用途": "家庭共同开支"}
        for action in ({"编号": 1, "操作": "通过"}, {**approve, "支出用途": "工作"},
                       {**approve, "操作": "排除", "说明": "重复"}, {**approve, "分录": meal["proposal"]}):
            with self.assertRaisesRegex(ValueError, "支出用途"):
                self.review(action)
        with self.assertRaisesRegex(ValueError, "账户"):
            self.review(approve, {**approve, "编号": 2})
        self.assertEqual(self.statuses(), {1: "待审核", 2: "待审核"})
        self.assertFalse(snapshot(self.db)[0])
        self.review(approve, {"编号": 2, "操作": "通过", "分录": [
            {**unknown["proposal"][0], "账户": "现金", "支出用途": "fucking money"}]})
        self.assertEqual(counts(inbox(self.db))["其中有疑点"], 0)
        self.assertFalse(any(r["待补字段"] or r["疑点"] for r in inbox(self.db)))
        self.assertNotIn("支出用途", inbox(self.db)[0]["建议"][0])
        self.assertEqual(snapshot(self.db)[1]["2025-01"]["按用途"],
                         {"家庭共同开支": Decimal("12.34"), "fucking money": Decimal("12.35")})

    def test_transfer_needs_both_accounts_and_cannot_take_a_purpose(self):
        transfer = {"类型": "转账", "转出账户": "零钱", "金额": "12.34"}
        self.load([{**entry(1), "direction": "不计收支", "proposal": [transfer]}])
        self.assertEqual(inbox(self.db)[0]["待补字段"], ["转入账户"])
        self.assertIn("零钱 → 转入账户待核对", review_page(inbox(self.db)))
        action = {"编号": 1, "操作": "通过"}
        with self.assertRaisesRegex(ValueError, "转入账户"):
            self.review(action)
        with self.assertRaisesRegex(ValueError, "支出用途"):
            self.review({**action, "支出用途": "个人日常支出"})
        with self.assertRaises(ValueError):
            self.review({**action, "分录": [{**transfer, "转入账户": "零钱"}]})
        self.assertEqual(self.statuses(), {1: "待审核"})
        self.review({**action, "分录": [{**transfer, "转入账户": "储蓄卡"}]})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(len(rows), 1)
        self.assertEqual(months["2025-01"]["收支笔数"], 0)
        self.assertEqual(months["2025-01"]["账户变动"],
                         {"零钱": Decimal("-12.34"), "储蓄卡": Decimal("12.34")})

    def test_multiple_expenses_need_individual_purposes(self):
        parts = [{"类型": "支出", "账户": "零钱", "一级分类": "吃", "金额": amount}
                 for amount in ("10", "2.34")]
        self.load([{**entry(1), "proposal": parts}])
        action = {"编号": 1, "操作": "通过"}
        with self.assertRaisesRegex(ValueError, "支出用途"):
            self.review({**action, "支出用途": "家庭共同开支"})
        parts[0]["支出用途"] = "家庭共同开支"
        with self.assertRaisesRegex(ValueError, "第 2 项"):
            self.review({**action, "分录": parts})
        parts[1]["支出用途"] = "个人日常支出"
        self.review({**action, "分录": parts})
        self.assertEqual(snapshot(self.db)[1]["2025-01"]["按用途"],
                         {"家庭共同开支": Decimal("10.00"), "个人日常支出": Decimal("2.34")})

    def test_company_payment_and_reimbursement_link_without_personal_cash_flow(self):
        expense = entry(1)
        del expense["proposal"][0]["支出用途"]
        incoming = {**entry(2, issues=["请核实款项性质"]), "amount_cents": 1234,
                    "direction": "收入", "proposal": []}
        self.load([expense, incoming])
        self.assertEqual(inbox(self.db)[1]["待补字段"], ["分录"])
        self.review({"编号": 1, "操作": "通过", "支出用途": "公司代报销"})
        original = inbox(self.db)[0]["已记编号"][0]
        action = {"编号": 2, "操作": "通过", "说明": "公司返还代垫款"}
        line = {"类型": "报销回款", "金额": "12.34", "原单": original}
        with self.assertRaisesRegex(ValueError, "账户"):
            self.review({**action, "分录": [line]})
        self.review({**action, "分录": [{**line, "账户": "工资卡"}]})
        rows, months, *_ = snapshot(self.db)
        self.assertEqual(rows[inbox(self.db)[1]["已记编号"][0]]["原单"], original)
        self.assertEqual(months["2025-01"]["收入"], 0)
        self.assertEqual(months["2025-01"]["净支出"], 0)
        self.assertEqual(months["2025-01"]["账户变动"],
                         {"零钱": Decimal("-12.34"), "工资卡": Decimal("12.34")})

    def test_source_follows_origin_and_survives_correction(self):
        self.load([entry(1)])
        ali = {**entry(2), "trade_no":"test-1"}
        with self.db:
            result = stage(self.db, "b"*64, [ali], "sample.csv", "CSV", source="支付宝导入")
        self.assertEqual(result["批次"], "ALI-0001")
        self.assertEqual([v["来源"] for v in inbox(self.db)], ["微信导入", "支付宝导入"])
        self.review({"编号":1,"操作":"通过"}, {"编号":2,"操作":"通过"})
        with self.db:
            post(self.db,[{"类型":"支出","日期":"2025-01-01","金额":18,"账户":"微信零钱",
                           "一级分类":"吃","支出用途":"个人日常支出"}])
            post(self.db,[{"操作":"更正","id":"b202501-001","账户":"工资卡"}])
        rows = snapshot(self.db)[0]
        self.assertEqual([v["来源"] for v in rows.values()], ["微信导入", "支付宝导入", "手动记账"])
        with self.assertRaises(ValueError):
            post(self.db,[{"操作":"更正","id":"b202501-001","来源":"手动记账"}])


if __name__ == "__main__":
    unittest.main()
