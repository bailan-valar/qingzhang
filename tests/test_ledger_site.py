"""Loopback API integration tests with disposable books, review sheet and sample CSV."""
import base64
from http.client import HTTPConnection
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import ledger
import ledger_site as site


SAMPLE = """交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号
2025-02-03 11:21:16,餐饮美食,测试商家,测试午餐,支出,12.34,花呗,交易成功,example-order-one
"""
SHEET = """# 支付宝对话核对单

**2025 年 1 月 1 日至 12 月 31 日**
**状态**　核对中，未定稿
完整原表共 1 条。

## 全量分类

> - **1 号**　02-03 11:21　支出 ¥12.34　测试午餐　花呗　交易成功　ALI-0001　原表 2 行
>   初判 · 测试商品

## 定稿前检查

**定稿确认**　待用户确认
"""
MANUAL = {"action": "manual", "entry": {
    "日期": "2025-02-01", "类型": "支出", "金额": "17.05", "一级分类": "吃",
    "支出用途": "个人日常支出", "账户": "现金", "备注": "模拟早餐",
}}


class SiteAPITest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.live = ledger.Ledger(self.root / "live")
        self.test = ledger.Ledger(self.live.home / "导入测试" / site.TEST_FOLDER)
        for book in (self.live, self.test):
            self.assertTrue(book.home.is_relative_to(self.root))
            book.init()
            with ledger.connect(book.path, "rw") as db:
                book.attach_catalog(db, write=True)
        self.enterContext(patch.object(ledger, "HOME", self.live.home))
        self.enterContext(patch.object(ledger, "VAULT", self.root / "vault" / "记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root / "local")}))
        ledger.VAULT.mkdir(parents=True)
        self.enterContext(patch.object(site, "TEST", self.test.home))
        self.enterContext(patch.object(site, "REVIEW", self.root / "review.md"))
        site.REVIEW.write_text(SHEET, encoding="utf8")

        # Explicit --home on every subprocess, even for requests targeting 'live'.
        # The publication command must run in-process to inherit the temporary vault.
        self.real_cli = site.cli
        self.enterContext(patch.object(site, "cli", self.isolated_cli))
        self.server = site.ThreadingHTTPServer(("127.0.0.1", 0), site.App)
        self.server.previews = {}
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        thread = Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def isolated_cli(self, args, payload=None):
        if args[:1] == ["--home"]:
            self.assertEqual(args[1], str(self.test.home))
            if "--publish-test" in args:
                self.assertEqual(args[2:], ["library", "--write", "--publish-test"])
                return ledger.run(SimpleNamespace(home=self.test.home, command="library",
                                                   write=True, publish_test=True, month=None))
        else:
            self.assertNotIn("--home", args)
            args = ["--home", str(self.live.home), *args]
        return self.real_cli(args, payload)

    def request(self, route, data=None, code=200, headers=None):
        headers = {"Origin": self.origin, "X-Qingzhang": "1", "Sec-Fetch-Site": "same-origin",
                   "Content-Type": "application/json", **(headers or {})}
        headers = {k: v for k, v in headers.items() if v is not None}
        body = None if data is None else json.dumps(data, ensure_ascii=False).encode("utf8")
        conn = HTTPConnection("127.0.0.1", self.server.server_port, timeout=20)
        try:
            conn.request("GET" if body is None else "POST", route, body=body, headers=headers)
            response = conn.getresponse()
            result = json.loads(response.read())
            self.assertEqual(response.status, code, result)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            return result
        finally:
            conn.close()

    def books(self):
        return {p: p.read_bytes() for p in self.root.rglob("*.sqlite3")}

    def test_origin_and_request_guards_for_reads_and_writes(self):
        before = self.books()
        self.assertEqual(self.request("/api/data", headers={"Origin": None})["ledger"], [])
        for headers in ({"Host": "other.invalid"}, {"Origin": "https://other.invalid"},
                        {"Sec-Fetch-Site": "cross-site"}, {"X-Qingzhang": None}):
            with self.subTest(headers=headers):
                self.request("/api/data", code=403, headers=headers)
                self.request("/api/preview", MANUAL, code=403, headers=headers)
        self.request("/api/preview", MANUAL, code=403, headers={"Origin": None})
        self.request("/api/preview", MANUAL, code=403, headers={"Content-Type": "text/plain"})
        self.request("/api/preview", {"action":"manual", "entry":dict(MANUAL["entry"], 操作="撤销")},
                     code=400)
        self.assertFalse(self.server.previews)
        self.assertEqual(self.books(), before)

    def test_manual_preview_then_commit_original_only_once(self):
        before = self.books()
        preview = self.request("/api/preview", MANUAL)
        self.assertFalse(preview["result"]["saved"])
        self.assertEqual(before, self.books())
        ticket = {"ticket": preview["ticket"]}
        self.request("/api/commit", ticket, code=403, headers={"Origin": "https://other.invalid"})
        self.assertEqual(before, self.books())
        self.assertTrue(self.request("/api/commit", ticket)["saved"])
        after = self.books()
        self.request("/api/commit", ticket, code=400)
        self.assertEqual(after, self.books())
        data = self.request("/api/data")
        self.assertEqual(len(data["ledger"]), 1)
        row = data["ledger"][0]
        self.assertEqual((row["source"], row["amount"], row["memo"]), ("手动记账", 1705, "模拟早餐"))
        self.assertFalse(data["imports"])
        self.assertEqual(before[self.test.path], after[self.test.path])

    def test_expired_ticket_and_changed_preview_cannot_write(self):
        before = self.books()
        with patch.object(site, "process", return_value={"count": 1}) as process:
            expired = self.request("/api/preview", MANUAL)["ticket"]
            self.server.previews[expired] = (0, MANUAL, {"count": 1})
            self.request("/api/commit", {"ticket": expired}, code=400)
            ticket = self.request("/api/preview", MANUAL)["ticket"]
            process.return_value = {"count": 2}
            self.request("/api/commit", {"ticket": ticket}, code=400)
            self.request("/api/commit", {"ticket": ticket}, code=400)
            self.assertFalse(any(c.kwargs.get("write") for c in process.call_args_list))
        self.assertEqual(before, self.books())

    def test_staged_import_and_review_write_only_the_correct_targets(self):
        body = {"action": "import", "format": "alipay", "scope": "test", "filename": "示例.csv",
                "file": base64.b64encode(SAMPLE.encode("utf8")).decode("ascii")}
        before = self.books()
        self.request("/api/preview", dict(body, file="!"), code=400)
        self.request("/api/preview", dict(body, scope="unrecognized"), code=400)
        preview = self.request("/api/preview", body)
        self.assertEqual(preview["result"]["新增待审核"], 1)
        self.assertEqual(before, self.books())
        ticket = {"ticket": preview["ticket"]}
        saved = self.request("/api/commit", ticket)
        self.assertNotIn("warning", saved)
        self.assertEqual(saved["批次"], "ALI-0001")
        self.request("/api/commit", ticket, code=400)
        after = self.books()
        for path in (self.live.path, self.live.catalog, self.test.path):
            self.assertEqual(before[path], after[path])
        self.assertNotEqual(before[self.test.catalog], after[self.test.catalog])
        self.assertTrue((ledger.VAULT.parent/"导入记录库"/"测试"/"测试记录.md").exists())
        data = self.request("/api/data")
        self.assertEqual(len(data["imports"]), 1)
        record = data["imports"][0]
        self.assertEqual((record["source"], record["scope"], record["status"]),
                         ("支付宝导入", "test", "待审核"))
        self.assertFalse(data["ledger"])
        version = data["review"]["version"]
        change = {"id": 1, "status": "已核对", "purpose": "家庭共同开支", "note": "仅留意见"}
        review = {"version": version, "changes": [change]}
        self.request("/api/review", review, code=403, headers={"Origin": "https://other.invalid"})
        self.request("/api/review", dict(review, changes=[dict(change, id=2)]), code=400)
        self.assertEqual(site.REVIEW.read_text(encoding="utf8"), SHEET)
        updated = self.request("/api/review", review)
        self.assertNotEqual(updated["version"], version)
        self.assertEqual(updated["notes"]["1"]["edit"]["note"], "仅留意见")
        self.request("/api/review", review, code=400)
        fresh = self.request("/api/data")
        self.assertEqual(fresh["review"], updated)
        self.assertFalse(fresh["ledger"])
        self.assertEqual(fresh["imports"], data["imports"])
        self.assertEqual(after, self.books())

    def test_mismatched_review_row_or_scope_cannot_be_edited(self):
        body = {"version": site.read_review(site.REVIEW)["version"],
                "changes": [{"id": 1, "status": "已核对"}]}
        record = {"id": 1, "scope": "test", "source": "支付宝导入", "status": "待审核",
                  "row": 2, "batch": "ALI-0001", "date": "2025-02-03", "amount": 1234}
        for override in ({"scope": "live"}, {"source": "微信导入"}, {"status": "已排除"},
                         {"amount": 1235}, {"row": 3}, {"batch": "ALI-0002"}, {"date": "2025-02-04"}):
            with self.subTest(override=override), patch.object(site, "load_data", return_value={
                    "imports": [{**record, **override}], "warnings": []}):
                self.request("/api/review", body, code=400)
                self.assertEqual(site.REVIEW.read_text(encoding="utf8"), SHEET)
