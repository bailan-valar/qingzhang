"""Synthetic bank-PDF parser tests. No real account or transaction data is used."""
from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import bank_pdf_reader as bank
import qz_remote


def _abc_debit_page(rows: list[dict], *, account: str = "6222000012345678") -> str:
    header = (
        "交易日期           交易时间          交易摘要         交易金额          本次余额         对手信息              "
        "日 志 号          交易渠道          交易附言"
    )
    starts = [header.index(label) for label in bank._ABC_DEBIT_LABELS] + [1000]
    lines = [
        "中国农业银行账户活期交易明细清单",
        f"户名：测试用户                                                            账户：{account}",
        "币种：人民币                                                                                    汇钞标识：本币",
        "起止日期：20260101-20261231                                                   电子流水号：TEST",
        header,
    ]

    def place(values: dict[int, str]) -> str:
        chars = [" "] * 1000
        for index, value in values.items():
            start = starts[index]
            chars[start:start + len(value)] = value
        return "".join(chars).rstrip()

    for row in rows:
        lines.append(place(row["main"]))
        for index, value in row.get("continuations", []):
            lines.append(place({index: value}))
    return "\n".join(lines)


class AbcDebitTests(unittest.TestCase):
    def test_columns_continuations_dates_and_candidate_directions(self):
        page = _abc_debit_page([
            {"main": {0: "20261220", 1: "091902", 2: "测试支付", 3: "-406.98", 4: "108464.90",
                      5: "测试小额贷款", 6: "K000000001", 7: "电子商务", 8: "测试附言"},
             "continuations": [(5, "有限公司"), (8, "续行")]},
            {"main": {0: "20261221", 2: "结息", 3: "+4.23", 4: "108469.13", 5: "--", 6: "0000000001", 8: "个人活期结息"}},
            {"main": {0: "20261221", 2: "利息税", 3: "+0.00", 4: "108469.13", 5: "--", 6: "0000000001", 8: "个人活期结息"}},
            {"main": {0: "20261005", 2: "约定还款", 3: "-15.00", 4: "21846.08", 5: "对方", 6: "X1"}},
            {"main": {0: "20261126", 1: "140725", 2: "微信支付", 3: "-1000.00", 4: "8929.30",
                      5: "测试钱包", 6: "J1", 7: "电子商务", 8: "测试订单微信零钱充值账户"}},
            {"main": {0: "20261204", 1: "170301", 2: "转存", 3: "+100000.00", 4: "108929.30",
                      5: "测试公司", 6: "E1", 7: "其他", 8: "其他"}},
        ])
        rows = bank._parse_abc_debit_pages([page])
        self.assertEqual(len(rows), 6)
        self.assertEqual([row["row_no"] for row in rows], [1, 2, 3, 4, 5, 6])
        first = rows[0]
        self.assertEqual(first["at"], "2026-12-20 09:19:02")
        self.assertEqual(first["direction"], "支出")
        self.assertEqual(first["amount_cents"], 40698)
        self.assertEqual(first["raw"]["交易对方"], "测试小额贷款有限公司")
        self.assertEqual(first["raw"]["收/付款方式"], "农业银行储蓄卡(5678)")
        self.assertIn("续行", first["raw"]["商品说明"])
        self.assertIn("用途", first["issues"][0])
        self.assertEqual(rows[1]["at"], "2026-12-21")
        self.assertEqual(rows[1]["direction"], "收入")
        self.assertEqual(rows[1]["amount_cents"], 423)
        self.assertEqual(rows[2]["direction"], "不计收支")
        self.assertEqual(rows[2]["amount_cents"], 0)
        self.assertEqual(rows[3]["direction"], "不计收支")
        self.assertEqual(rows[4]["direction"], "不计收支")
        self.assertEqual(rows[5]["direction"], "收入")
        self.assertEqual(len({row["trade_no"] for row in rows}), 6)

    def test_second_page_can_have_different_column_widths(self):
        first = _abc_debit_page([{"main": {0: "20260101", 2: "消费", 3: "-1.00", 4: "9.00", 5: "甲", 6: "X1"}}])
        # Simulate the compact last-page layout from a bank PDF. Column starts
        # are read from that page's own header, not hard-coded to page one.
        header = "交易日期     交易时间     交易摘要     交易金额    本次余额    对手信息       日 志 号     交易渠道      交易附言"
        starts = [header.index(label) for label in bank._ABC_DEBIT_LABELS]
        chars = [" "] * 300
        for idx, value in {0: "20260102", 1: "081500", 2: "消费", 3: "-2.00", 4: "7.00", 5: "乙", 6: "X2", 7: "网上银行", 8: "测试"}.items():
            chars[starts[idx]:starts[idx] + len(value)] = value
        second = "\n".join([
            "中国农业银行账户活期交易明细清单", "户名：测试用户 账户：6222000012345678",
            "交易日期     交易时间     交易摘要     交易金额    本次余额    对手信息       日 志 号     交易渠道      交易附言",
            "".join(chars).rstrip(),
        ])
        rows = bank._parse_abc_debit_pages([first, second])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1]["at"], "2026-01-02 08:15:00")
        self.assertEqual(rows[1]["raw"]["交易对方"], "乙")
        self.assertIn("测试", rows[1]["raw"]["商品说明"])


def _cmb_credit_page() -> str:
    return "\n".join([
        "招商银行信用卡对账单（个人消费卡账户 2026年01月）（补）",
        "CMB Credit Card Statement (2026.01)",
        "账单日 2026年01月12日",
        "本期账务明细 Transaction Details",
        " 人民币账户 RMB A/C",
        "还款",
        "            01/01      自动还款                                                 -100.00                2255             -100.00",
        "消费",
        "12/31      01/01      测试商户甲                                              10.00               4543             10.00(CN)",
        "01/03      01/04      GOOGLE *TEST 汇率 7.0                                     70.00               2255             10.00(US)",
        "01/05      01/05      测试商户甲                                              10.00               4543             10.00(CN)",
        "退款",
        "01/02      01/03      测试商户乙                                             -10.00               4543            -10.00(CN)",
        "费用",
        "01/05      01/05      消费6次免年费300元                                        0.00               4543              0.00",
        "利息",
        "01/12      01/12      循环利息                                                1.23               0000              0.00",
        "本期应还金额 = 上期账单金额 - 上期还款金额 + 本期账单金额 - 本期调整金额 + 循环利息",
    ])


class CmbCreditTests(unittest.TestCase):
    def test_sections_cross_year_foreign_currency_duplicates_and_zero(self):
        rows = bank._parse_cmb_credit_pages([_cmb_credit_page()])
        self.assertEqual(len(rows), 7)
        self.assertEqual([row["row_no"] for row in rows], list(range(1, 8)))
        self.assertTrue(all(row["at"].count(" ") == 0 for row in rows))
        repayment, spend, foreign, spend2, refund, fee, interest = rows
        self.assertEqual((repayment["at"], repayment["direction"]), ("2026-01-01", "不计收支"))
        self.assertEqual((spend["at"], spend["direction"], spend["amount_cents"]),
                         ("2025-12-31", "支出", 1000))
        self.assertEqual(foreign["raw"]["收/付款方式"], "招商银行信用卡(2255)")
        self.assertIn("交易地金额 10.00 US", foreign["raw"]["商品说明"])
        self.assertIn("外币", " ".join(foreign["issues"]))
        self.assertNotEqual(spend["trade_no"], spend2["trade_no"])
        self.assertEqual((refund["direction"], refund["amount_cents"]), ("不计收支", 1000))
        self.assertEqual((fee["direction"], fee["amount_cents"]), ("不计收支", 0))
        self.assertEqual((interest["direction"], interest["amount_cents"]), ("支出", 123))
        self.assertEqual(interest["raw"]["收/付款方式"], "")
        self.assertIn("0000", " ".join(interest["issues"]))


def _abc_credit_page() -> str:
    return "\n".join([
        "农业银行信用卡对账单2026年01月（补）",
        "您的信用卡账户 Statement Information",
        "卡号          625998******1234    账单周期         2026/01/11-2026/02/10   到期还款日          2026/03/07",
        "交易明细",
        "交易日期      入账日期       卡号后四位                    交易描述                        交易金额/币种       入账金额/币种",
        "● 还款",
        " 260204    260204          约定还款                                                2.50/CNY       2.50/CNY",
        "● 消费",
        " 260122    260122    1234  网上消费 财付通，测试商户                                         3.96/CNY      -3.96/CNY",
        " 260123    260123    1234  测试退款                                                       1.00/CNY       1.00/CNY",
        "温馨提示",
        "  1/2",
    ])


class AbcCreditTests(unittest.TestCase):
    def test_sign_and_section_semantics_without_inventing_time(self):
        rows = bank._parse_abc_credit_pages([_abc_credit_page()])
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(row["at"].count(" ") == 0 for row in rows))
        self.assertEqual(rows[0]["at"], "2026-02-04")
        self.assertEqual(rows[0]["direction"], "不计收支")
        self.assertEqual(rows[0]["amount_cents"], 250)
        self.assertEqual(rows[0]["raw"]["收/付款方式"], "农业银行信用卡(1234)")
        self.assertEqual(rows[1]["at"], "2026-01-22")
        self.assertEqual((rows[1]["direction"], rows[1]["amount_cents"]), ("支出", 396))
        self.assertEqual(rows[2]["direction"], "不计收支")
        self.assertEqual(rows[2]["amount_cents"], 100)


class CmbDebitTests(unittest.TestCase):
    def test_single_cell_and_compact_line_layouts(self):
        compact = "\n".join([
            "招商银行交易流水",
            "账号：6214********1234",
            "2026-12-01  CNY  -12.50  987.65  测试消费  模拟商户A",
            "2026-12-02  CNY   88.00  1075.65  测试入账  模拟商户B",
        ])
        rows = bank._parse_cmb_debit_pages([compact])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["raw"]["收/付款方式"], "招商银行储蓄卡(1234)")
        self.assertEqual((rows[0]["direction"], rows[0]["amount_cents"]), ("支出", 1250))
        self.assertEqual((rows[1]["direction"], rows[1]["amount_cents"]), ("收入", 8800))
        single = "\n".join([
            "招商银行交易流水",
            "账 号：6214********1234",
            "2026-12-01", "CNY", "-12.50", "987.65", "测试消费", "模拟商户A",
            "2026-12-02", "CNY", "88.00", "1075.65", "测试入账", "模拟商户B",
        ])
        rows2 = bank._parse_cmb_debit_pages([single])
        self.assertEqual(len(rows2), 2)
        self.assertEqual([r["direction"] for r in rows2], ["支出", "收入"])
        self.assertEqual([r["row_no"] for r in rows2], [1, 2])
        self.assertEqual(rows2[0]["at"], "2026-12-01")
        self.assertEqual(rows2[0]["raw"]["收/付款方式"], "招商银行储蓄卡(1234)")

    def test_paired_layout_and_plain_text_reconstructs_wrapped_party_and_filters_footer(self):
        layout = ["\n".join([
            "招商银行交易流水",
            "2025-12-21   CNY   0.77   1,741.91   账户结息",
            "2026-01-25   CNY   -1,234.56   500.00   快捷支付   支付宝信贷业务待还款账户",
            "2026-01-25   CNY   -20.00   480.00   快捷支付   蚂蚁（杭州）基金销售有限公",
        ])]
        plain = ["\n".join([
            "1/1",
            "招商银行交易流水",
            "记账日期 货币 交易金额 联机余额 交易摘要 对手信息",
            "Date Currency Transaction Amount Balance Transaction Type Counter Party",
            "2025-12-21 CNY 0.77 1,741.91 账户结息",
            "应付利息-应付个人活期存款利",
            "息(自动计提)（新) ",
            "957151720611009810",
            "2026-01-25 CNY -1,234.56 500.00 快捷支付 支付宝信贷业务待还款账户 20882236820613300156",
            "2026-01-25 CNY -20.00 480.00 快捷支付 蚂蚁（杭州）基金销售有限公 司 20884216445242130156",
            "2/1",
            "记账日期 货币 交易金额 联机余额 交易摘要 对手信息",
            "温馨提示：本页为合成测试页脚，不得混入交易对手。",
        ])]
        rows = bank._parse_cmb_debit_pages(layout, plain)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0]["raw"]["交易对方"], "应付利息-应付个人活期存款利息(自动计提)（新)")
        self.assertEqual(rows[0]["direction"], "收入")
        self.assertEqual(rows[1]["raw"]["交易对方"], "支付宝信贷业务待还款账户")
        self.assertEqual(rows[1]["direction"], "不计收支")
        self.assertEqual(rows[2]["raw"]["交易对方"], "蚂蚁（杭州）基金销售有限公司")
        self.assertEqual(rows[2]["direction"], "不计收支")
        self.assertNotIn("温馨提示", " ".join(row["raw"]["交易对方"] for row in rows))


class DispatchAndImportShapeTests(unittest.TestCase):
    def test_dispatch_returns_source_and_sha256(self):
        pages = [_cmb_credit_page()]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.pdf"
            path.write_bytes(b"%PDF-synthetic")
            with patch.object(bank, "_extract_pdf_pages", return_value=pages):
                source, fingerprint, items = bank.read_bank_pdf(path, 10)
        self.assertEqual(source, bank.CMB_CREDIT_SOURCE)
        self.assertEqual(len(fingerprint), 64)
        self.assertEqual(len(items), 7)

    def test_bank_items_convert_to_pending_import_payload_without_private_text(self):
        rows = bank._parse_cmb_credit_pages([_cmb_credit_page()])
        items = qz_remote._import_rows(bank.CMB_CREDIT_SOURCE, rows)
        self.assertEqual(len(items), 7)
        self.assertTrue(all(len(row["tradeHash"]) == 64 for row in items))
        self.assertTrue(all(row["time"] == "" for row in items))
        self.assertEqual(items[0]["account"], "招商银行信用卡(2255)")
        self.assertNotIn("private", " ".join(str(row) for row in items).lower())


if __name__ == "__main__":
    unittest.main(verbosity=2)
