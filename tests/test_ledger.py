"""End-to-end ledger checks with synthetic transactions in an isolated home."""
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path


CLI = Path(__file__).resolve().parent.parent / "ledger.py"
MEAL = {"日期": "2025-04-06", "类型": "支出", "金额": "26.35", "支出用途": "个人日常支出",
        "一级分类": "吃", "账户": "钱包", "备注": "测试午餐"}


class LedgerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.db = self.home / "ledger.sqlite3"
        self.reports = self.home / "reports"
        self.cli("init")
        self.assertTrue(self.db.is_file())
        self.assertTrue((self.reports / "个人账本.md").is_file())

    def cli(self, *args, batch=None, fail=False):
        result = subprocess.run(
            [sys.executable, "-B", str(CLI), "--home", str(self.home), *args],
            input=json.dumps(batch, ensure_ascii=False) if batch else "",
            cwd=self.home, encoding="utf-8", capture_output=True, timeout=30,
        )
        if fail:
            self.assertNotEqual(result.returncode, 0, result.stdout)
            return
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        return json.loads(result.stdout)

    def save(self, *items, fail=False):
        return self.cli("batch", "--write", batch=items, fail=fail)

    def sql(self, query, path=None):
        with closing(sqlite3.connect((path or self.db).as_uri() + "?mode=ro", uri=True)) as db:
            return db.execute(query).fetchall()

    def test_preview_and_failed_batch_leave_no_changes(self):
        def snapshot():
            return {p: p.read_bytes() for p in self.home.rglob("*") if p.is_file()}

        initial = snapshot()
        preview = self.cli("batch", batch=[MEAL])
        self.assertEqual(preview["按月"]["2025-04"]["净支出"], "26.35")
        self.assertEqual(snapshot(), initial)
        self.save(MEAL, {**MEAL, "金额": "3.001"}, fail=True)
        self.assertEqual(self.cli("show")["记录总数"], 0)
        self.assertEqual(self.sql("SELECT count(*) FROM change_logs"), [(0,)])
        self.assertEqual(self.sql("SELECT count(*) FROM transactions"), [(0,)])

    def test_duplicates_and_integer_storage(self):
        original = {**MEAL, "来源": "支付宝", "订单号": "test-0001"}
        self.save(original)
        self.save({**MEAL, "日期": "2025-04-07"}, fail=True)
        self.save({**original, "金额": "10.00", "确认另笔": True}, fail=True)
        self.assertEqual(self.sql("SELECT amount_cents, typeof(amount_cents) FROM transactions"),
                         [(2635, "integer")])
        self.save({**MEAL, "确认另笔": True})
        self.assertEqual(self.cli("show")["按月"]["2025-04"]["净支出"], "52.70")

    def test_transfers_and_cross_month_refunds(self):
        salary = {"日期": "2025-04-02", "类型": "收入", "金额": "4,500.00",
                  "一级分类": "工资", "账户": "卡"}
        transfer = {"日期": "2025-04-03", "类型": "转账", "金额": "300",
                    "转出账户": "卡", "转入账户": "钱包"}
        pay = {**transfer, "类型": "还款", "转入账户": "信用卡", "金额": "450"}
        self.save(MEAL, salary, transfer, pay)
        result = self.cli("show", "--details", "--month", "2025-04")
        self.assertEqual(len(result["明细"]), 4)
        april = result["按月"]["2025-04"]
        self.assertEqual(april["收支笔数"], 2)
        self.assertEqual(april["结余"], "4,473.65")
        self.assertEqual(april["账户变动"]["钱包"], "273.65")
        self.assertEqual(april["账户变动"]["卡"], "3,750.00")
        key = next(r["id"] for r in result["明细"] if r["类型"] == "支出")
        refund = {"日期": "2025-05-01", "类型": "退款", "原单": key,
                  "金额": "6.35", "账户": "钱包"}
        self.save(refund)
        months = self.cli("show")["按月"]
        self.assertEqual(months["2025-04"]["按分类"]["吃"], "20.00")
        self.assertEqual(months["2025-05"]["收入"], "0.00")
        self.assertEqual(months["2025-05"]["账户变动"]["钱包"], "6.35")
        self.save({**refund, "金额": "20.01"}, fail=True)
        self.save({"操作": "撤销", "id": key}, fail=True)
        self.save({**refund, "金额": "20.00"})
        april = self.cli("show")["按月"]["2025-04"]
        self.assertEqual(april["收支笔数"], 1)
        self.assertEqual(april["净支出"], "0.00")
        self.assertEqual(april["结余"], "4,500.00")

    def test_edits_reports_audit_and_backups(self):
        self.save(MEAL)
        key = self.cli("show", "--details")["明细"][0]["id"]
        report = self.reports / "月度账单" / "2025-04.md"
        self.assertIn(MEAL["备注"], report.read_text(encoding="utf-8"))
        self.save({"操作": "更正", "id": key, "金额": "19.75"})
        self.assertIn("19.75", report.read_text(encoding="utf-8"))
        report.unlink()
        self.cli("sync")
        self.assertIn("19.75", report.read_text(encoding="utf-8"))
        self.save({"操作": "撤销", "id": key})
        self.assertEqual(self.cli("show")["记录总数"], 0)
        self.assertGreaterEqual(self.sql("SELECT count(*) FROM change_logs")[0][0], 3)
        self.save(MEAL)
        self.assertNotEqual(self.cli("show", "--details")["明细"][0]["id"], key)
        backups = list((self.home / "backups").glob("*.sqlite3"))
        self.assertTrue(backups)
        for backup in backups:
            self.assertEqual(self.sql("PRAGMA integrity_check", backup), [("ok",)])
        self.assertTrue(any(self.sql("SELECT count(*) FROM transactions", p)[0][0]
                            for p in backups))

    def test_budget_account_anchor_and_merchant_rule(self):
        self.save({"操作": "预算", "月份": "2025-04", "金额": 200},
                  {"操作": "余额", "账户": "钱包", "基准日": "2025-04-05", "余额": 100},
                  {"操作": "分类规则", "商户": "示例", "一级分类": "吃"})
        automatic = {**MEAL, "商户": "示例"}
        del automatic["一级分类"]
        self.save({**MEAL, "日期": "2025-04-05", "金额": "5.00", "不计预算": "是"},
                  automatic)
        data = self.cli("show", "--details", "--month", "2025-04")
        self.assertEqual(data["按月"]["2025-04"]["按分类"]["吃"], "31.35")
        accounts = (self.reports / "账户管理.md").read_text(encoding="utf-8")
        self.assertIn("73.65", accounts)  # Only expenses after the anchor affect balance.
        month = (self.reports / "月度账单" / "2025-04.md").read_text(encoding="utf-8")
        self.assertIn("200.00", month)
        self.assertIn("173.65", month)  # Excluded spend still counts in net expense.

    def test_manual_report_change_blocks_batch(self):
        self.save(MEAL)
        report = self.reports / "个人账本.md"
        edited = report.read_bytes() + "\n手动添加的内容\n".encode("utf-8")
        report.write_bytes(edited)
        self.save({**MEAL, "金额": "12.50"}, fail=True)
        self.assertEqual(report.read_bytes(), edited)
        self.assertEqual(self.sql("SELECT amount_cents FROM transactions"), [(2635,)])

    def test_import_id_cannot_be_reused(self):
        args = ("batch", "--import-id", "test-april-2025", "--write")
        self.cli(*args, batch=[MEAL])
        self.cli(*args, batch=[{**MEAL, "金额": "45.80"}], fail=True)
        self.assertEqual(self.cli("show")["记录总数"], 1)
        self.assertEqual(self.sql("SELECT amount_cents FROM transactions"), [(2635,)])

    def test_alipay_origin_and_source_filters(self):
        from tests.test_alipay_reader import HEADER, row
        csv = self.home / "sample.csv"
        csv.write_bytes((HEADER+row()).encode("gb18030"))
        self.cli("alipay", str(csv), "--limit", "1", "--write")
        self.assertEqual(self.cli("library","--source","支付宝导入")["待审核"], 1)
        self.assertEqual(self.cli("inbox","--source","微信导入")["待审核"], 0)
        self.cli("review","--write",batch=[{"操作":"通过","编号":1}],fail=True)
        self.assertEqual(self.cli("inbox","--issues")["明细"][0]["待补字段"], ["支出用途"])
        self.cli("review","--write",batch=[{"操作":"通过","编号":1,"支出用途":"家庭共同开支"}])
        self.assertEqual(self.cli("show","--purpose","家庭共同开支")["明细"][0]["来源"], "支付宝导入")
        self.save({**MEAL,"账户":"支付宝余额"})
        for label in ["支付宝导入","手动记账"]:
            data = self.cli("show","--source",label)
            self.assertEqual(data["记录总数"],1)
            self.assertEqual(data["明细"][0]["来源"],label)
        self.assertEqual(self.cli("show","--source","微信导入")["记录总数"],0)
        self.assertIn("支付宝导入",(self.reports/"月度账单"/"2025-06.md").read_text(encoding="utf8"))
        self.assertIn("手动记账",(self.reports/"月度账单"/"2025-04.md").read_text(encoding="utf8"))

    def test_account_and_purpose_drill_down(self):
        advance = {**MEAL, "支出用途":"公司代报销", "金额": "60", "账户":"卡（1001）"}
        other = {**MEAL, "支出用途":"fucking money"}
        route = {"日期":"2025-04-10", "类型":"转账", "金额":"40",
                 "转出账户":"钱包", "转入账户":"卡(1001)"}
        changes = self.save(advance, other, route)["变更"]
        self.assertEqual(changes[0]["不计预算"], "是")
        self.save({"日期":"2025-05-10", "类型":"报销回款", "金额":"40",
                   "原单":changes[0]["id"], "账户":"钱包"})
        april = self.cli("show","--account","卡（1001）","--month","2025-04")
        self.assertEqual((april["流入"], april["流出"], april["净变动"]), ("40.00","60.00","-20.00"))
        wallet = self.cli("show","--account","钱包","--source","手动记账")
        self.assertEqual(wallet["净变动"], "-26.35")
        self.assertEqual(april["明细"][1]["id"], wallet["明细"][1]["id"])
        self.assertEqual((april["明细"][1]["变动"],wallet["明细"][1]["变动"]), ("40.00","-40.00"))
        company = self.cli("show","--purpose","公司代报销")
        self.assertEqual([r["类型"] for r in company["明细"]], ["支出","报销回款"])
        self.assertEqual(company["明细"][1]["原单用途"],"公司代报销")
        self.assertEqual(self.cli("show","--incomplete")["记录总数"],0)

    def prepare_v1_fixture(self):
        # Recreate the original, nullable v1 layout in this test's private --home.
        schema = CLI.with_name("schema.sql").read_text(encoding="utf-8")
        start = schema.index("    purpose TEXT")
        end = schema.index("    amount_cents INTEGER NOT NULL CHECK", start)
        legacy = (schema[:start]+schema[end:]).replace(",'报销回款'", "").replace(
            " AND t.purpose IS NOT '公司代报销'", "").replace("user_version=2", "user_version=1")
        self.db.unlink()
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executescript(legacy)
            db.execute("INSERT INTO categories(kind,name) VALUES('支出','吃')")
            db.execute("""INSERT INTO transactions(id,day,kind,amount_cents,category,sub,source)
                          VALUES('b202502-001','2025-02-02','支出',1200,'吃','—','手动记账')""")
            db.execute("""INSERT INTO transactions(id,day,kind,amount_cents,original_id,source)
                          VALUES('b202502-002','2025-02-03','退款',200,'b202502-001','微信导入')""")

    def test_first_v1_write_preserves_originals_and_is_atomic(self):
        self.prepare_v1_fixture()
        before = self.db.read_bytes()
        self.assertEqual(self.cli("show","--incomplete")["记录总数"], 2)
        preview = self.cli("batch", batch=[MEAL])
        self.assertEqual(preview["按月"]["2025-02"]["按用途"]["待补充"],"10.00")
        self.assertEqual(self.db.read_bytes(),before)
        self.save(MEAL, {**MEAL,"账户":"微信"},fail=True)
        self.assertEqual(self.db.read_bytes(),before)
        self.save({"操作":"更正","id":"b202502-001","支出用途":"公司代报销","账户":"工资卡"},
                  {"操作":"更正","id":"b202502-002","账户":"微信零钱"})
        self.assertEqual(self.sql("PRAGMA user_version"),[(2,)])
        self.assertEqual(self.sql("PRAGMA user_version", self.home/"backups"/"previous.sqlite3"),[(1,)])
        self.assertEqual(self.cli("show","--source","微信导入")["明细"][0]["原单"],"b202502-001")
        self.assertEqual(self.cli("show")["按月"]["2025-02"]["待报销"],"10.00")
        self.assertEqual(self.cli("check")["待更新"],[])

    def test_review_can_be_the_first_v1_post(self):
        from tests.test_alipay_reader import HEADER, row
        self.prepare_v1_fixture()
        source = self.home / "sample.csv"
        source.write_bytes((HEADER+row()).encode("utf-8"))
        self.cli("alipay", str(source), "--limit", "1", "--write")
        decisions = [{"操作":"通过","编号":1,"支出用途":"公司代报销"}]
        self.cli("review",batch=decisions)
        self.assertEqual(self.sql("PRAGMA user_version"),[(1,)])
        self.assertEqual(self.cli("library")["待审核"],1)
        self.cli("review","--write",batch=decisions)
        self.assertEqual(self.sql("PRAGMA user_version"),[(2,)])
        self.assertEqual(self.cli("library")["已入账"],1)
        self.assertEqual(self.cli("show","--account","余额宝")["净变动"],"-1,001.20")
        self.assertEqual(self.cli("show")["按月"]["2025-06"]["净支出"],"0.00")


if __name__ == "__main__":
    unittest.main()
