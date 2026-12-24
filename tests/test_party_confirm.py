"""Exercise both bridge transactions in temporary books with synthetic orders."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import alipay_reader
import ledger
import party_confirm as group
import plugin_bridge as bridge
from review_queue import stage
from sources import ALIPAY
import wechat_reader


SAVED = {"性质":"支出", "一级分类":"吃", "支出用途":"个人日常支出"}


def wx(n, **changes):
    fields = {"交易时间":"2025-01-01 11:30:15", "交易对方":"蜜雪冰城", "当前状态":"支付成功",
              "收/支":"支出", "交易类型":"商户消费", "金额(元)":f"11.{n:02d}",
              "交易单号":f"private-order-{n}", "商品":f"示例饮品 {n}", "支付方式":"零钱"}
    return wechat_reader._candidate(n, {**fields, **changes})


def ali(n):
    return alipay_reader._candidate(n, {"交易时间":"2025-01-01 11:31:31", "交易对方":"示例商户",
            "交易状态":"交易成功", "收/支":"支出", "交易分类":"日用百货", "金额":f"20.{n:02d}",
            "交易订单号":f"other-private-{n}", "商品说明":f"日用品 {n}", "收/付款方式":"示例银行信用卡（1234）"})


class PartyConfirmTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(ledger, "HOME", self.root / "db"))
        self.enterContext(patch.object(ledger, "VAULT", self.root / "vault" / "记账"))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA":str(self.root / "local")}))
        ledger.VAULT.mkdir(parents=True)
        self.book = bridge._book("test")
        self.assertTrue(self.book.home.is_relative_to(self.root))
        self.book.init()
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)
            with db:
                stage(db, "a"*64, [wx(1), wx(2)])
                stage(db, "b"*64, [ali(3), ali(4)], sheet="CSV", source=ALIPAY)
                stage(db, "c"*64, [wx(5, 交易类型="转账", 当前状态="对方已收钱"),
                                   wx(6, 商品="退款"), wx(7, 支付方式="微信"), wx(8)])
            self.book.publish_library(db, {}, export=True)
            self.book.publish(db, {}, archive=True)

    def request(self, *ids):
        data = bridge.handle({"op":"parties", "scope":"test"})
        self.assertTrue(data["ok"], data.get("error"))
        cards = {i["编号"]:i for i in data["items"]}
        return {"scope":"test", "rows":[{"编号":i, "版本":cards[i]["版本"]} for i in ids]}

    def save(self, *ids, draft=SAVED):
        res = bridge.handle({"op":"draft", "draft":draft, **self.request(*ids)})
        self.assertTrue(res["ok"], res.get("error"))
        return self.request(*ids)

    def preview(self, req):
        return group.handle(self.book, {"op":"group-preview", **req})

    def commit(self, req, token):
        return group.handle(self.book, {"op":"group-commit", "token":token, **req})

    def files(self):
        return {p:p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_project_is_retained_from_draft_through_review(self):
        draft = dict(SAVED, 一级分类="工作", 二级分类="软件订阅", 项目="示例项目", 说明="订阅服务")
        req = self.save(3,4,draft=draft)
        preview = self.preview(req)
        self.assertEqual([row["分录"]["项目"] for row in preview["lines"]],["示例项目"]*2)
        self.commit(req,preview["token"])
        items = bridge.handle({"op":"detail","scope":"test","batch":"ALI-0001"})["items"]
        self.assertEqual([i["已记分录"][0]["项目"] for i in items],["示例项目"]*2)

    def test_reimbursement_label_preserves_actual_payment_account(self):
        draft = dict(SAVED,一级分类="工作",二级分类="服务费",支出用途="公司代报销",
                     报销账户="示例公司",说明="本人垫付")
        req = self.save(3,4,draft=draft)
        preview = self.preview(req)
        for row in preview["lines"]:
            line = row["分录"]
            self.assertEqual(line["账户"], "示例银行信用卡(1234)")
            self.assertIn("报销账户 · 示例公司",line["备注"])
            self.assertEqual(line["不计预算"],"是")

    def test_preview_readonly_and_confirm_across_batches(self):
        req = self.save(1,2,8)
        before = self.files()
        preview = self.preview(req)
        self.assertEqual((preview["count"], preview["amount"]), (3,"33.11"))
        self.assertEqual([r["分录"]["二级分类"] for r in preview["lines"]], ["零食饮料"]*3)
        self.assertNotIn("private-order", json.dumps(preview))
        self.assertEqual(self.files(), before)
        result = self.commit(req, preview["token"])
        self.assertEqual(result["lines"], preview["lines"])
        with ledger.connect(self.book.path) as db:
            self.book.attach_catalog(db)
            rows = list(ledger.snapshot(db)[0].values())
            self.assertEqual([i["备注"] for i in rows], ["示例饮品 1", "示例饮品 2", "示例饮品 8"])
            self.assertTrue(all(i["商户"]=="蜜雪冰城" and i["来源"]=="微信导入" and
                                i["账户"]=="微信零钱" and i["二级分类"]=="零食饮料" for i in rows))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM imports.history").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM imports.review_items WHERE status='待审核'").fetchone()[0],5)
        self.assertTrue((self.book.backups / "previous.sqlite3").is_file())
        self.assertTrue((self.book.backups / "导入记录库" / "previous.sqlite3").is_file())
        with self.assertRaises(ValueError):
            self.commit(req, preview["token"])

    def test_subcategory_overrides_default_without_changing_import(self):
        def cards():
            return bridge.handle({"op":"detail", "scope":"test", "batch":"WX-0001"})["items"]

        original = [r["建议"] for r in cards()]
        self.assertEqual([s[0]["二级分类"] for s in original], ["零食饮料"]*2)
        draft = dict(SAVED, 二级分类="餐饮外卖")
        req = self.save(1,2,draft=draft)
        pending = cards()
        self.assertEqual([r["草稿"] for r in pending], [draft]*2)
        self.assertEqual([r["建议"] for r in pending], original)
        preview = self.preview(req)
        self.assertEqual([r["分录"]["二级分类"] for r in preview["lines"]], ["餐饮外卖"]*2)
        self.assertEqual(self.commit(req, preview["token"])["lines"], preview["lines"])
        posted = cards()
        self.assertEqual([r["已记分录"][0]["二级分类"] for r in posted], ["餐饮外卖"]*2)
        self.assertEqual([r["建议"] for r in posted], original)

    @unittest.skipUnless(shutil.which("node"), "检查插件单笔编辑器需要 Node.js")
    def test_single_card_and_group_use_same_subcategory(self):
        # Exercise the actual card adapter without opening Obsidian or executing any plugin requests.
        script = """
            const fs = require('fs');
            const src = fs.readFileSync('main.js','utf8').replace('// include parties.js',
                () => fs.readFileSync('parties.js','utf8'));
            const mocks = name => name === 'obsidian'
                ? {Modal:class{},Plugin:class{},ItemView:class{}} : {};
            const withDraft = new Function('require', 'module', src+'\\nreturn withDraft;')(mocks,{});
            const card = JSON.parse(fs.readFileSync(0,'utf8'));
            const line = withDraft(card).建议[0];
            process.stdout.write(JSON.stringify({line, original:card.建议}));
        """
        for chosen in (None, "餐饮外卖"):
            draft = SAVED if chosen is None else dict(SAVED, 二级分类=chosen)
            req = self.save(1,2,draft=draft)
            card = bridge.handle({"op":"detail", "scope":"test", "batch":"WX-0001"})["items"][0]
            output = subprocess.check_output(["node","-e",script],input=json.dumps(card).encode("utf8"),
                                             cwd=Path(__file__).resolve().parent.parent / "plugin",timeout=10)
            converted = json.loads(output)
            self.assertEqual(converted["original"], card["建议"])
            self.assertEqual(converted["line"], self.preview(req)["lines"][0]["分录"])
            self.assertEqual(converted["line"]["二级分类"], chosen or "零食饮料")
        single = {"scope":"test", "batch":"WX-0001", "version":card["版本"],
                  "decision":{"编号":card["编号"], "操作":"通过", "分录":[converted["line"]]}}
        for op in ("preview", "commit"):
            response = bridge.handle({"op":op, **single})
            self.assertTrue(response["ok"], response.get("error"))
        rows = bridge.handle({"op":"detail", "scope":"test", "batch":"WX-0001"})["items"]
        self.assertEqual(rows[0]["已记分录"][0]["二级分类"], "餐饮外卖")
        self.assertEqual(rows[0]["建议"], card["建议"])
        self.assertEqual(rows[1]["状态"], "待审核")

    def test_invalid_subcategories_do_not_replace_existing_drafts(self):
        req = self.save(1,2)
        before = self.files()
        bad = [{"性质":kind,"二级分类":"餐饮外卖"} for kind in ("转账","借款","还款","收入")]
        bad.append({"性质":"支出","支出用途":"个人日常支出","二级分类":"餐饮外卖"})
        bad.extend(dict(SAVED, 二级分类=sub) for sub in ("", "  ", "餐饮|外卖"))
        bad.extend(dict(SAVED, 项目=project) for project in ("", "示例\n项目", "wxid_private", "12345678901"))
        bad.append({"性质":"转账","项目":"测试项目"})
        for draft in bad:
            with self.subTest(draft=draft):
                result = bridge.handle({"op":"draft", "draft":draft, **req})
                self.assertFalse(result["ok"])
        self.assertEqual(self.files(), before)
        self.assertEqual(self.request(1,2), req)

    def test_tampering_and_expiry(self):
        req = self.save(1,2)
        before = self.files()
        with patch.object(group, "time", return_value=1000):
            token = self.preview(req)["token"]
            for altered in [dict(req, scope="live"), dict(req, rows=req["rows"][:1]),
                            dict(req, rows=req["rows"][::-1]), dict(req, batch="WX-0001"),
                            dict(req, decision={"操作":"通过"}), self.request(1,1)]:
                with self.assertRaises(ValueError):
                    self.commit(altered, token)
            for bad in [None, "", "1000."+"f"*64]:
                with self.assertRaises(ValueError):
                    self.commit(req, bad)
        with self.assertRaisesRegex(ValueError, "过期"):
            self.commit(req, token)
        self.assertEqual(self.files(), before)
        token = self.preview(req)["token"]
        req = self.save(1,2)
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.commit(req, token)

    def test_ordinary_alipay_without_proposal_requires_explicit_explanation(self):
        draft = dict(SAVED, 一级分类="日用购物")
        with self.assertRaisesRegex(ValueError, "说明"):
            self.preview(self.save(3,4,draft=draft))
        draft.update(说明="已确认两笔日用品分类和实际用途")
        req = dict(self.save(3,4,draft=draft), batch="ALI-0001")
        preview = self.preview(req)
        line = preview["lines"][0]
        self.assertEqual(line["说明"], draft["说明"])
        self.assertEqual(line["分录"]["账户"], "示例银行信用卡(1234)")
        self.assertNotIn("二级分类", line["分录"])
        self.assertNotIn("other-private", json.dumps(preview))
        req = self.save(3,4,draft=dict(draft, 二级分类="超市日用"))
        preview = self.preview(req)
        self.assertEqual([r["分录"]["二级分类"] for r in preview["lines"]], ["超市日用"]*2)
        self.assertTrue(self.commit(req,preview["token"])["ok"])

    def test_current_eligibility_rechecked_after_new_duplicate(self):
        req = self.save(1,2)
        preview = self.preview(req)
        cards = bridge.handle({"op":"parties", "scope":"test"})["items"]
        for item in cards:
            self.assertEqual(bool(group.block_reason(item)), item["编号"] not in (1,2))
        with ledger.connect(self.book.path, "rw") as db:
            self.book.attach_catalog(db, write=True)
            with db:
                stage(db, "d"*64, [wx(9, **{"金额(元)":"11.01"})])
        with self.assertRaisesRegex(ValueError, "单独核对"):
            self.commit(req, preview["token"])
        with ledger.connect(self.book.path) as db:
            self.assertFalse(ledger.snapshot(db)[0])

    def test_unresolved_items_and_conflicting_drafts(self):
        with self.assertRaises(ValueError):
            self.preview(self.request(1,2))
        for draft in [{"性质":"借款"}, {"性质":"支出"}, dict(SAVED,一级分类="出行")]:
            with self.assertRaises(ValueError):
                self.preview(self.save(1,2,draft=draft))
        self.save(1)
        self.save(2,draft=dict(SAVED,说明="另外核实"))
        for ids in [(1,2), (1,3), (1,6)]:
            with self.assertRaises(ValueError):
                self.preview(self.request(*ids))
        for n in (5,7):
            with self.assertRaises(ValueError):
                self.preview(self.save(n,draft=dict(SAVED,说明="备注")))
        with ledger.connect(self.book.path) as db:
            self.assertFalse(ledger.snapshot(db)[0])

    def test_failure_after_posting_rolls_back_whole_selection(self):
        req = self.save(1,2)
        token = self.preview(req)["token"]
        before = self.files()
        with patch.object(ledger.Ledger,"catalog_plan",side_effect=ValueError("报表冲突")):
            with self.assertRaisesRegex(ValueError, "报表冲突"):
                self.commit(req,token)
        self.assertEqual(self.files(), before)
        with patch.object(ledger.Ledger,"publish_library",side_effect=OSError("报表发布失败")):
            result = self.commit(req,token)
        self.assertFalse(result["ok"])
        self.assertTrue(result["committed"])
        with self.assertRaises(ValueError):
            self.commit(req,token)
