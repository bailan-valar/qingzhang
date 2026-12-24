"""Isolated Site review tests. No configured ledger or vault files are touched."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ledger_site_review as review


SAMPLE = """# 支付宝对话核对单

**2035 年 1 月 1 日至 12 月 31 日**　支付宝导入 · 测试库

**状态**　核对中，未定稿，分类意见未批量回写

完整原表共 4 条。
另有 1 笔暂跳过，[[#疑点 09 示例分组|18 号余额待查]]。

### 疑点 09 示例分组

**核对答复**　保留这段文字。

## 全量分类

### 3 月分类

> [!example]- 示例
>
> - **17 号**　03-05 09:31:50　支出 ¥2,345.67　示例甲　余额　交易成功　ALI-9999　原表 20 行
>   已答 · 配件 · 测试用途 · 疑点 09 · 复核建议　补充说明
> - **18 号**　03-05 09:32　收入 ¥0.01　示例乙　账户　交易成功　ALI-9999　原表 21 行
>   初判 · 收款 · 疑点 09
> - **19 号**　03-06 09:32　不计收支 ¥0.00　示例丙　余额　交易成功　ALI-9999　原表 22 行
>   已有草稿 · 零元订单
> - **20 号**　03-06 09:33　支出 ¥1.00　示例丁　余额　交易关闭　ALI-9999　原表 23 行
>   已排除 · 排除

## 定稿前检查

**定稿确认**　待用户确认
"""


class SiteReviewTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "核对单.md"
        self.original = SAMPLE.encode("utf8")
        self.path.write_bytes(self.original)
        self.version = review.read_review(self.path)["version"]
        self.change = {"id": 17, "status": "已核对", "purpose": "家庭共同开支",
                       "category": "测试 | 用品", "note": "样本一\n样本二 #文字 *强调* & &#123; \\"}

    def test_read_only(self):
        sheet = review.read_review(self.path)
        self.assertFalse(sheet["warning"])
        self.assertEqual(sheet["notes"]["17"], {
            "batch": "ALI-9999", "row": 20, "date": "2035-03-05", "amount": 234567,
            "stage": "已答", "group": "09", "topic": "示例分组", "summary": "配件 · 测试用途",
            "advice": "补充说明", "held": False, "edit": None,
        })
        self.assertTrue(sheet["notes"]["18"]["held"])
        self.assertEqual(sheet["notes"]["18"]["amount"], 1)
        self.assertEqual(sheet["notes"]["19"]["group"], "")
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_roundtrip_preserves_text_and_updates_only_latest(self):
        for source in [self.original, b"\xef\xbb\xbf" + self.original.replace(b"\n", b"\r\n")]:
            self.path.write_bytes(source)
            version = review.read_review(self.path)["version"]
            result = review.save_review(self.path, version, [self.change, {"id": 18, "status": "待查"}])
            self.assertEqual(review.read_review(self.path), result)
            self.assertTrue(self.path.read_bytes().startswith(source))
            self.assertEqual(result["notes"]["17"]["edit"],
                             {k: v for k, v in self.change.items() if k != "id"})
            self.assertEqual(result["notes"]["17"]["stage"], "已答")
            self.assertEqual(result["notes"]["18"]["edit"]["status"], "待查")
            result = review.save_review(self.path, result["version"], [{"id": 18, "status": "已标记"}])
            self.assertEqual(self.path.read_bytes().count(b"| 18 | ALI-"), 1)
            self.assertEqual(result["notes"]["18"]["edit"]["status"], "已标记")
            result = review.save_review(self.path, result["version"],
                                        [{"id": i, "status": "清除"} for i in (17, 18)])
            self.assertEqual(result["version"], version)
            self.assertEqual(self.path.read_bytes(), source)

    def test_invalid_batch_does_not_partially_save(self):
        for invalid in [{"id": 20}, {"id": 999}, {"id": True}, {"id": "18"}, {"id": 17},
                        {"path": "other"}, {"status": "通过"}, {"purpose": "自定义"},
                        {"category": "字" * 81}, {"note": "字" * 501}, {"note": None},
                        {"note": "1234567890123456"}, {"note": "![[test]]"},
                        {"note": "<img src=x>"}, {"category": "\x00"},
                        {"note": "javascript:run()"}, {"note": "a\u202eabc"}]:
            change = {"id": 18, "status": "待查", **invalid}
            with self.subTest(fields=invalid), self.assertRaises(ValueError):
                review.save_review(self.path, self.version, [self.change, change])
            self.assertEqual(self.path.read_bytes(), self.original)

    def test_protect_foreign_changes(self):
        changed = self.original + b"\nmanual note\n"
        self.path.write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "刷新"):
            review.save_review(self.path, self.version, [self.change])
        self.assertEqual(self.path.read_bytes(), changed)
        self.path.write_bytes(self.original)
        original_atomic = review.ledger.atomic

        def concurrent_write(path, data, new):
            path.write_bytes(changed)
            original_atomic(path, data, new)

        with patch.object(review.ledger, "atomic", concurrent_write), self.assertRaisesRegex(ValueError, "刷新"):
            review.save_review(self.path, self.version, [self.change])
        self.assertEqual(self.path.read_bytes(), changed)

    def test_parallel_same_version_saves_once(self):
        def try_write(n):
            try:
                review.save_review(self.path, self.version, [{**self.change, "id": n}])
                return True
            except ValueError as exc:
                self.assertIn("刷新", str(exc))
                return False

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sum(pool.map(try_write, (17, 18))), 1)
        self.assertEqual(sum(bool(x["edit"]) for x in review.read_review(self.path)["notes"].values()), 1)

    def test_missing_damaged_and_finalized_sheets(self):
        self.path.unlink()
        self.assertTrue(review.read_review(self.path)["warning"])
        for text in [SAMPLE.replace("共 4 条", "共 9 条"),
                     SAMPLE.replace("**18 号**", "**17 号**"),
                     SAMPLE.replace("原表 21 行", "原表 20 行"),
                     SAMPLE.replace("核对中，未定稿", "已定稿"),
                     SAMPLE.replace("待用户确认", "已确认")]:
            with self.subTest(text=text[-40:]):
                raw = text.encode("utf8")
                self.path.write_bytes(raw)
                self.assertTrue(review.read_review(self.path)["warning"])
                with self.assertRaises(ValueError):
                    review.save_review(self.path, review.ledger.digest(raw), [self.change])
                self.assertEqual(self.path.read_bytes(), raw)

    def test_preserve_manual_text_outside_block_reject_broken_table(self):
        review.save_review(self.path, self.version, [self.change])
        after = b"\nExtra notes\n"
        old = self.path.read_bytes()
        self.path.write_bytes(old + after)
        version = review.read_review(self.path)["version"]
        review.save_review(self.path, version, [{"id": 17, "status": "清除"}])
        self.assertEqual(self.path.read_bytes(), self.original + after)
        for damaged in [old.replace(b"| 17 |", b"| 18 |"), old.replace(b"v1 -->", b"v2 -->"),
                        old.replace(b"| 17 |", b"free text\n| 17 |"), old + old]:
            self.path.write_bytes(damaged)
            self.assertTrue(review.read_review(self.path)["warning"])
            with self.assertRaises(ValueError):
                review.save_review(self.path, review.ledger.digest(damaged), [self.change])
            self.assertEqual(self.path.read_bytes(), damaged)


if __name__ == "__main__":
    unittest.main()
