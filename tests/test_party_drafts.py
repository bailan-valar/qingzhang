"""All fixtures live under a disposable home; never import a private statement here."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ledger
import plugin_bridge as bridge
from review_queue import stage
from tests.test_plugin_bridge import example


def sample(n, party="测试餐馆", *, raw=None, **kw):
    item = example(n)
    item["proposal"][0]["金额"] = f"{item['amount_cents']/100:.2f}"
    item["raw"].update({"交易对方":party, "当前状态":"支付成功", **(raw or {})})
    return {**item, **kw}


def select(*rows):
    return [{"编号":item["编号"],"版本":item["版本"]} for item in rows]


class PartyDraftTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(ledger,"HOME",root/"db"))
        self.enterContext(patch.object(ledger,"VAULT",root/"vault"/"记账"))
        ledger.VAULT.mkdir(parents=True)
        self.book = bridge._book("test")
        self.assertTrue(self.book.home.is_relative_to(root))
        self.book.init()
        self.stage([sample(1), sample(2)])

    def stage(self, rows, source="微信导入"):
        with ledger.connect(self.book.path,"rw") as db:
            self.book.attach_catalog(db,write=True)
            with db:
                stage(db,"b"*64,rows,source=source)

    def call(self, op="parties", *, ok=True, **kwargs):
        result = bridge.handle({"scope":"test","op":op,**kwargs})
        self.assertEqual(result["ok"],ok,result.get("error"))
        return result

    def sql(self, query):
        with ledger.connect(self.book.catalog) as db:
            return [tuple(row) for row in db.execute(query)]

    def test_draft_only_no_approval_reversible_and_aba_resistant(self):
        before = self.book.path.read_bytes()
        initial = self.book.catalog.read_bytes()
        rows = self.call()["items"]
        self.assertEqual(initial,self.book.catalog.read_bytes())
        self.assertNotIn("12345678901",json.dumps(rows))
        self.assertEqual(rows,self.call("detail",batch="WX-0001")["items"])
        self.assertTrue(all(not c["单独核对"] and c["草稿"] is None for c in rows))
        self.assertEqual([],self.sql("SELECT name FROM sqlite_master WHERE name='party_drafts'"))
        original = self.sql("SELECT * FROM review_items")
        draft = {"性质":"借款","说明":"模拟归类"}
        self.assertEqual(2,self.call("draft",rows=select(*rows),draft=draft)["count"])
        self.assertTrue((self.book.backups/"导入记录库"/"草稿前.sqlite3").is_file())
        self.assertEqual(original,self.sql("SELECT * FROM review_items"))
        self.assertEqual([],self.sql("SELECT * FROM history"))
        self.assertEqual(before,self.book.path.read_bytes())
        self.call("draft",rows=select(*rows),draft=draft,ok=False)
        self.call("preview",batch="WX-0001",decision={"编号":1,"操作":"通过"},version=rows[0]["版本"],ok=False)
        after = self.call("detail",batch="WX-0001")["items"]
        self.assertEqual([draft,draft],[x["草稿"] for x in after])
        self.assertEqual(rows[0]["建议"],after[0]["建议"])
        self.assertEqual(rows[1]["疑点"],after[1]["疑点"])
        self.assertEqual(1,self.call("draft",rows=select(after[0]),draft=None)["count"])
        current = self.call(batch="")["items"]
        self.assertIsNone(current[0]["草稿"])
        self.assertNotEqual(rows[0]["版本"],current[0]["版本"])
        self.assertEqual(current[1],after[1])
        self.call("draft",rows=select(*rows),draft=draft,ok=False)
        self.assertEqual(before,self.book.path.read_bytes())

    def test_cross_scope_mixed_groups_and_staleness_fail_atomically(self):
        self.stage([sample(3,"其他商户"),sample(4,direction="收入"),sample(5)])
        self.stage([sample(6)],source="支付宝导入")
        all_rows = self.call()["items"]
        a,b,other,income,later,ali = all_rows
        initial = self.book.catalog.read_bytes()
        for rows in [(a,other),(a,income),(b,ali),(a,a),()]:
            self.call("draft",rows=select(*rows),draft={"性质":"还款"},ok=False)
        self.call("draft",rows=select(a,later),batch="WX-0001",draft={"性质":"借款"},ok=False)
        self.call("draft",rows=select(income),draft={"性质":"支出"},ok=False)
        self.call("draft",rows=select(a),scope="other",draft={"性质":"还款"},ok=False)
        self.assertEqual(initial,self.book.catalog.read_bytes())
        self.call("draft",rows=select(a,later),draft={"性质":"转账"})
        self.call("draft",rows=select(b,a),draft={"性质":"借款"},ok=False)
        self.assertIsNone(self.call()["items"][1]["草稿"])
        self.call("draft",rows=select(income),draft={"性质":"收入"})

    def test_invalid_payload_no_schema_or_data_change(self):
        rows = select(*self.call()["items"])
        initial = self.book.catalog.read_bytes()
        for draft in [None,{},{"性质":"排除"},{"性质":"支出","操作":"通过"},{"性质":"收入"},
                      {"性质":"转账","支出用途":"家庭共同开支"},{"性质":"还款","一级分类":"其他"},
                      {"性质":"支出","一级分类":"未知"},{"性质":"支出","支出用途":"随便"},
                      {"性质":"支出","说明":"12345678901234"},{"性质":"借款","说明":"a"*1001}]:
            self.call("draft",rows=rows,draft=draft,ok=False)
        self.call("draft",rows=rows,ok=False)
        self.call("draft",rows=rows,draft={"性质":"转账"},decision={"操作":"通过"},ok=False)
        self.call("draft",rows=[dict(rows[0],编号=True)],draft={"性质":"还款"},ok=False)
        with patch.object(ledger,"backup",side_effect=OSError("模拟备份失败")):
            self.call("draft",rows=rows,draft={"性质":"支出"},ok=False)
        self.assertEqual(initial,self.book.catalog.read_bytes())

    def test_displayed_names_and_draft_notes_cannot_expose_handles(self):
        secrets = ("wxid_demo_private", "a@example.invalid", "12345678")
        self.stage([sample(n, secret, proposal=[{"商户":secret, "类型":"收入"}])
                    for n, secret in enumerate(secrets, start=3)])
        cards = self.call()["items"]
        self.assertTrue(all(row["单独核对"] for row in cards[2:]))
        for secret in secrets:
            self.assertNotIn(secret,json.dumps(cards[2:], ensure_ascii=False))
            self.call("draft",rows=select(cards[0]),draft={"性质":"转账","说明":secret},ok=False)

    def test_risky_records_blocked_new_duplicate_invalidates_previous_selection(self):
        before = self.call()["items"][0]
        self.stage([sample(3,amount_cents=1201,at="2025-02-02 01:00:00"),
                    sample(4,"/"),sample(5,"李*"),sample(6,"支付宝"),sample(7,"发出群红包"),
                    sample(8,raw={"当前状态":"已关闭"}),sample(9,raw={"交易类型":"退款"}),
                    sample(10,proposal=[{"类型":"支出"},{"类型":"转账"}]),
                    sample(11,direction="不计收支"),sample(12,issues=["同一联系人同额转账"]),
                    sample(13,raw={"商品说明":"部分退款"})])
        self.call("draft",rows=select(before),draft={"性质":"支出"},ok=False)
        for item in self.call()["items"]:
            if item["编号"]==2:
                self.assertEqual([],item["单独核对"])
            else:
                self.assertTrue(item["单独核对"])
                self.call("draft",rows=select(item),draft={"性质":"借款"},ok=False)

    def test_mixed_payment_needs_separate_check(self):
        self.stage([sample(3,raw={"收/付款方式":"花呗&红包"}),
                    sample(4,raw={"收/付款方式":"花呗 ＋ 余额"}),
                    sample(5,raw={"收/付款方式":"花呗"})],source="支付宝导入")
        a,b,c=self.call()["items"][-3:]
        for row in (a,b):
            self.assertIn("组合付款",str(row["单独核对"]))
            self.call("draft",rows=select(c,row),draft={"性质":"支出"},ok=False)
        self.assertFalse(c["单独核对"])
        self.assertIsNone(self.call()["items"][-1]["草稿"])

    def test_transfer_accounts_are_hints_only_and_must_be_a_pair(self):
        rows = self.call()["items"]
        pair = {"性质":"转账", "转出账户":"示例甲", "转入账户":"项目往来"}
        before = self.book.path.read_bytes()
        for invalid in (dict(pair,性质="支出"),dict(pair,性质="借款"),dict(pair,转入账户="支付宝"),
                        dict(pair,转入账户="示例甲"),dict(pair,转入账户="账号123456789012345"),
                        dict(pair,转入账户="项目|往来"),{"性质":"转账","转入账户":"示例乙"}):
            self.call("draft",rows=select(*rows),draft=invalid,ok=False)
        self.call("draft",rows=select(*rows),draft=pair)
        after = self.call()["items"]
        self.assertEqual([row["草稿"] for row in after],[pair,pair])
        self.assertTrue(all(r["状态"]=="待审核" and r["批审限制"] for r in after))
        self.call("group-preview",rows=select(*after),ok=False)
        self.assertEqual(before,self.book.path.read_bytes())
        self.assertEqual([r["原始"] for r in rows],[r["原始"] for r in after])

    def test_alipay_transfer_hints_match_source_both_accounts_and_status(self):
        def transfer(n, party, product, pay, status="交易成功"):
            raw = {"交易状态":status, "收/支":"不计收支", "商品说明":product,
                   "交易分类":"信用借还" if party=="花呗" else "投资理财", "收/付款方式":pay}
            return sample(n,party,raw=raw,direction="不计收支",proposal=[])
        bank = "示例银行储蓄卡(1234)"
        bill = "花呗自动还款-2025年01月账单"
        self.stage([transfer(3,"余额宝","余额宝-自动转入","账户余额"),
                    transfer(4,"余额宝","余额宝-单次转入",bank),
                    transfer(5,"花呗",bill,"余额宝","还款成功"),
                    transfer(6,"花呗",bill,bank,"还款失败"),
                    transfer(7,"余额宝","转账收款到余额宝","账户余额"),
                    transfer(8,"余额宝","余额宝-单次转入",bank+"&红包")],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        a,b,c,failed,receipt,mixed = self.call(**opts)["items"]
        deposit = {"性质":"转账","转出账户":"支付宝余额","转入账户":"余额宝","说明":"已核实转存"}
        bill_pay = dict(deposit,转出账户="余额宝",转入账户="花呗",说明="已确认自动还款")
        initial = self.sql("SELECT * FROM review_items")
        original = self.book.path.read_bytes()
        for rows,draft in [([a,b],deposit),([a],dict(deposit,转入账户="其他")),
                           ([c],dict(bill_pay,转出账户=bank)),([failed],dict(bill_pay,转出账户=bank)),
                           ([receipt],deposit),([mixed],dict(deposit,转出账户=bank))]:
            self.call("review-hint",**opts,rows=select(*rows),draft=draft,ok=False)
        for item,draft in [(a,deposit),(b,dict(deposit,转出账户=bank)),(c,bill_pay)]:
            self.call("review-hint",**opts,rows=select(item),draft=draft)
        now = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in now],
                         [deposit,dict(deposit,转出账户=bank),bill_pay,None,None,None])
        self.assertTrue(all(r["单独核对"] and r["状态"]=="待审核" for r in now))
        self.call("group-preview",**opts,rows=select(now[0]),ok=False)
        self.assertEqual(self.sql("SELECT * FROM review_items"),initial)
        self.assertEqual(self.book.path.read_bytes(),original)

    def test_verified_transfers_preserve_same_amount_and_withdrawal_checks(self):
        def row(n, party, product, direction, category, pay, status="交易成功", same=True):
            raw = {"交易状态":status, "收/支":direction, "商品说明":product,
                   "交易分类":category, "收/付款方式":pay}
            return sample(n,party,raw=raw,direction=direction,proposal=[],
                          issues=["同额往来待核对"] if same else [])
        bank = "农业银行储蓄卡(1234)"
        party = "支付宝小荷包(????模拟)"
        pocket = "支付宝小荷包(模拟)"
        bill = "花呗主动还款-2025年02月账单"
        self.stage([
            row(3,"花呗",bill,"不计收支","信用借还","余额宝","还款成功"),
            row(4,"花呗",bill,"不计收支","信用借还","余额宝","还款失败"),
            row(5,"余额宝","转账收款到余额宝","不计收支","投资理财","账户余额"),
            row(6,"余额宝","转账收款到余额宝","不计收支","投资理财",bank),
            row(7,party,"支付宝小荷包-转入","支出","账户存取",bank),
            row(8,party,"支付宝小荷包-自动攒","支出","账户存取",bank),
            row(9,party,"支付宝小荷包-转出到余额","收入","账户存取","账户余额"),
            row(10,party,"支付宝小荷包-转出到银行卡","收入","转账红包","中国"+bank,"提现成功",False),
            row(11,party,"支付宝小荷包-转出到银行卡","收入","转账红包",bank,"提现失败",False),
            row(12,party,"支付宝小荷包-转入","收入","账户存取",bank),
        ],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        rows = self.call(**opts)["items"]
        original = self.sql("SELECT * FROM review_items")
        def hint(index, source, target, ok=True):
            draft = {"性质":"转账","转出账户":source,"转入账户":target,"说明":"已核对原单及转账双方"}
            self.call("review-hint",**opts,rows=select(rows[index]),draft=draft,ok=ok)
        for bad in [(1,"余额宝","花呗"), (3,bank,"余额宝"), (4,pocket,bank),
                    (5,bank,"支付宝小荷包(另一账户)"), (6,"支付宝余额",pocket),
                    (7,pocket,"农业银行储蓄卡(9999)"), (8,pocket,bank), (9,bank,pocket)]:
            hint(*bad,ok=False)
        for item in [(0,"余额宝","花呗"), (2,"支付宝余额","余额宝"), (4,bank,pocket),
                     (5,bank,pocket), (6,pocket,"支付宝余额"), (7,pocket,bank)]:
            hint(*item)
        now = self.call(**opts)["items"]
        self.assertEqual([k for k,r in enumerate(now) if r["草稿"]],[0,2,4,5,6,7])
        self.assertTrue(all(r["单独核对"] and r["状态"]=="待审核" for r in now))
        self.assertEqual(self.sql("SELECT * FROM review_items"),original)
        self.call("group-preview",**opts,rows=select(now[5]),ok=False)

    def test_mark_same_amount_charge_without_settling_it(self):
        def charge(n,party,product,channel):
            return sample(n, party, raw={"交易状态":"交易成功","收/支":"支出","交易分类":"文化休闲",
                          "商品说明":product,"收/付款方式":channel},proposal=[],issues=["同额记录"])
        store = "App Store & Apple Music"
        self.stage([charge(3,store,store+"；示例购买","花呗"),
                    charge(4,"阿里云","充值:阿里云服务购买","示例银行储蓄卡(1234)"),
                    charge(5,"阿里云","其他商品","余额宝"),
                    charge(6,"阿里云","充值:阿里云服务购买","余额宝&红包")],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        a,b,c,d = self.call(**opts)["items"]
        software = {"性质":"支出","一级分类":"工作","二级分类":"软件订阅","说明":"同额记录另核"}
        cloud = dict(software,二级分类="云服务",支出用途="公司代报销",报销账户="示例公司")
        for card,draft in [(c,cloud),(d,cloud),(b,software),(b,dict(cloud,账户="示例公司")),
                           (b,dict(cloud,报销账户="12345678901234")),(a,dict(cloud,支出用途="个人日常支出"))]:
            self.call("review-hint",**opts,rows=select(card),draft=draft,ok=False)
        for card,draft in [(a,software),(b,cloud)]:
            self.call("review-hint",**opts,rows=select(card),draft=draft)
        now = self.call(**opts)["items"]
        self.assertEqual([item["草稿"] for item in now],[software,cloud,None,None])
        for old,new in zip((a,b),now):
            for k in ("状态","原始","单独核对","疑点","已记编号"):
                self.assertEqual(old[k],new[k])
            self.assertTrue(new["批审限制"])
            self.call("group-preview",**opts,rows=select(new),ok=False)

    def test_purpose_hints_preserve_all_duplicate_and_promotion_warnings(self):
        bank = "示例银行储蓄卡(1234)"
        def item(n,party,product,pay,*,direction="支出",issues=None,proposal=None):
            raw = {"交易状态":"交易成功","收/支":direction,"收/付款方式":pay,
                   "商品说明":product,"交易分类":"投资理财" if party=="余额宝" else "日用百货"}
            return sample(n,party,raw=raw,direction=direction,issues=issues or [],proposal=proposal or [])
        suggested = dict(类型="支出",一级分类="出行",二级分类="停车",账户="花呗",金额="12.05")
        self.stage([item(3,"商店","会员",bank+"&示例银行立减金"),
                    item(4,"支付宝","医院停车费","花呗",issues=["同额"]),
                    item(5,"停车场","停车缴费","花呗",issues=["同额"],proposal=[suggested]),
                    item(6,"余额宝","余额宝-单次转入",bank+"&红包",direction="不计收支"),
                    item(7,"示例商户","会员",bank+"&余额宝"),
                    item(8,"支付宝","未知商品","花呗",issues=["同额"])],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        rows = self.call(**opts)["items"]
        a,b,c,d,e,f = rows
        member = dict(性质="支出",一级分类="工作",二级分类="软件订阅",支出用途="个人日常支出",
                      项目="示例",说明="保留抵扣提示")
        park = dict(性质="支出",一级分类="出行",二级分类="停车",支出用途="公司代报销",说明="保留同额提示")
        move = dict(性质="转账",转出账户=bank,转入账户="余额宝",说明="红包另核")
        self.call("review-hint",**opts,rows=select(d),draft=move,preserve=d["单独核对"][:1],ok=False)
        self.call("draft",**opts,rows=select(d),draft=move,preserve=d["单独核对"],ok=False)
        for card,draft in [(a,dict(member,金额="2.00")), (b,member),(c,member),(d,dict(move,转出账户="花呗")),
                           (d,dict(move,转入账户="支付宝余额")),(e,member),(f,park)]:
            self.call("review-hint",**opts,rows=select(card),draft=draft,preserve=card["单独核对"],ok=False)
        raw = self.sql("SELECT * FROM review_items")
        for card,draft in [(a,member),(b,park),(c,park),(d,move)]:
            self.call("review-hint",**opts,rows=select(card),draft=draft,preserve=card["单独核对"])
        saved = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in saved],[member,park,park,move,None,None])
        self.assertEqual(self.sql("SELECT * FROM review_items"),raw)
        for prev,now in zip(rows,saved[:4]):
            self.assertEqual(now["单独核对"],prev["单独核对"])
            self.assertTrue(now["批审限制"] and now["状态"]=="待审核")
            self.call("group-preview",**opts,rows=select(now),ok=False)

    def test_discount_keeps_paired_accounts_and_requires_matching_reference(self):
        def row(n, product, payment="花呗&到店支付立减券", party="模拟商户"):
            raw = {"交易状态":"交易成功","收/支":"支出","交易分类":"商业服务",
                   "商品说明":product,"收/付款方式":payment}
            return sample(n,party,raw=raw,proposal=[])
        self.stage([row(3,"模拟服务","花呗"), row(4,"模拟服务"), row(5,"其他服务"),
                    row(6,"模拟服务","花呗&余额宝"),row(7,"模拟服务",party="另一商户"),
                    row(8,"模拟零食")],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        source = self.call(**opts)["items"][0]
        draft = dict(性质="转账",转出账户="花呗",转入账户="模拟项目账户",说明="核实项目往来")
        self.call("draft",**opts,rows=select(source),draft=draft)
        a,b,c,d,e,f = self.call(**opts)["items"]
        opts = dict(opts,preserve=b["单独核对"])
        ref = select(a)[0]
        for card,link,edit in [(c,ref,draft),(d,ref,draft),(e,ref,draft),(b,select(source)[0],draft),
                               (b,ref,dict(draft,转入账户="其他项目")),(b,ref,dict(draft,转出账户="余额宝"))]:
            self.call("review-hint",**opts,rows=select(card),draft=edit,reference=link,ok=False)
        self.call("review-hint",**opts,rows=select(b),draft=draft,ok=False)
        self.call("review-hint",**opts,rows=select(b),draft=draft,reference=ref)
        food = dict(性质="支出",一级分类="吃",二级分类="零食饮料",支出用途="个人日常支出",说明="实际优惠另核")
        self.call("review-hint",**opts,rows=select(f),draft=food)
        cards = self.call(batch="ALI-0001")["items"]
        self.assertEqual([i["草稿"] for i in cards],[draft,draft,None,None,None,food])
        for orig,now in [(b,cards[1]),(f,cards[5])]:
            self.assertEqual(now["单独核对"],orig["单独核对"])
            self.assertEqual(now["原始"],orig["原始"])
            self.assertTrue(now["批审限制"] and now["状态"]=="待审核")
            self.call("group-preview",batch="ALI-0001",rows=select(now),ok=False)

    def test_top_up_and_instant_discount_remain_individually_reviewable(self):
        base = {"交易状态":"交易成功","收/支":"支出","交易分类":"商业服务",
                "收/付款方式":"花呗","商品说明":"示例平台充值"}
        warning = "请核实充值与后续实际消费，避免在购买资源包时重复计算。"
        self.stage([sample(3, "模拟服务", raw=base, proposal=[], issues=[warning]),
                    sample(4, "模拟服务", raw=base, proposal=[], issues=[warning, "原单同额待查"]),
                    sample(5, "模拟车场", raw={**base,"商品说明":"停车费","收/付款方式":"花呗&支付宝立减"},
                           proposal=[])],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        first,dup,park = self.call(**opts)["items"]
        self.assertEqual(len(first["单独核对"]),1)
        self.assertIn("充值",first["单独核对"][0])
        self.assertEqual(len(dup["单独核对"]),2)
        service = dict(性质="支出",一级分类="工作",二级分类="服务费",项目="模拟项目",
                       支出用途="个人日常支出",说明="保留充值核对")
        parking = dict(性质="支出",一级分类="出行",二级分类="停车",支出用途="fucking money",说明="另核抵扣")
        for row,draft,allow in [(dup,service,False),(first,dict(service,金额="9.90"),False),
                                (first,service,True),(park,parking,True)]:
            self.call("review-hint",**opts,rows=select(row),draft=draft,preserve=row["单独核对"],ok=allow)
        fresh = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in fresh],[service,None,parking])
        self.assertTrue(all(r["状态"]=="待审核" and r["单独核对"] for r in fresh))
        self.assertEqual(fresh[0]["疑点"],first["疑点"])
        self.assertEqual(fresh[2]["原始"],park["原始"])

    def test_pocket_purchase_classification_does_not_assign_a_debit(self):
        def purchase(n, **fields):
            raw = {"交易状态":"交易成功", "收/支":"不计收支", "交易分类":"日用百货",
                   "商品说明":"模拟商城-消费", "收/付款方式":"支付宝小荷包(模拟)&红包", **fields}
            return sample(n, "模拟商城", raw=raw, direction="不计收支", proposal=[],
                          issues=["核实组合支付金额"])
        self.stage([purchase(3), purchase(4,交易分类="账户存取"), purchase(5,商品说明="模拟转入"),
                    purchase(6, **{"收/付款方式":"余额&红包"})], source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        rows = self.call(**opts)["items"]
        card = rows[0]
        self.assertEqual(len(card["单独核对"]), 2)
        self.assertIn("组合付款", card["单独核对"][1])
        draft = dict(性质="支出", 一级分类="吃", 二级分类="零食饮料",
                     支出用途="个人日常支出", 说明="仅确认用途，实扣及红包待核")
        before = self.book.path.read_bytes()
        self.call("draft", **opts, rows=select(card), draft=draft, ok=False)
        self.call("review-hint", **opts, rows=select(card), draft=draft,
                  preserve=card["单独核对"][:1], ok=False)
        for row in rows[1:]:
            self.call("review-hint", **opts, rows=select(row), draft=draft,
                      preserve=row["单独核对"], ok=False)
        for extra in ({"账户":"支付宝余额"}, {"金额":"9.00"}, {"支出用途":""}):
            self.call("review-hint", **opts, rows=select(card), draft={**draft, **extra},
                      preserve=card["单独核对"], ok=False)
        self.call("review-hint", **opts, rows=select(card), draft=draft, preserve=card["单独核对"])
        updated = self.call(**opts)["items"]
        self.assertEqual(updated[1:], rows[1:])
        fresh = updated[0]
        self.assertEqual(fresh["草稿"], draft)
        for key in ("单独核对", "疑点", "建议", "原始", "方向", "金额", "状态", "已记编号"):
            self.assertEqual(fresh[key], card[key])
        self.call("group-preview", **opts, rows=select(fresh), ok=False)
        self.assertEqual(self.book.path.read_bytes(), before)

    def test_platform_parking_keeps_individual_review_and_original_suggestion(self):
        def fee(n, product, **extra):
            return sample(n, "支付宝", raw={"交易状态":"交易成功", "收/支":"支出",
                          "收/付款方式":"花呗","商品说明":product},
                          proposal=[], issues=["核对停车用途"], **extra)
        suggested = fee(3,"模拟商场停车缴费")
        suggested["proposal"] = [{"类型":"支出","账户":"花呗","金额":"12.03",
                                  "一级分类":"吃","二级分类":"餐饮外卖"}]
        self.stage([suggested,fee(4,"模拟医院停车费"),fee(5,"商场购物"),
                    fee(6,"停车费",amount_cents=1299),fee(7,"停车费",amount_cents=1299)],
                   source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        a,b,shopping,dup,_ = self.call(**opts)["items"]
        d = {"性质":"支出","一级分类":"出行","二级分类":"停车","支出用途":"个人日常支出","说明":"已核对行程"}
        for cards,draft in [([a,shopping],d),([a,dup],d),([a],dict(d,二级分类="其他")),
                            ([a],dict(d,支出用途="")),([a],dict(d,操作="通过"))]:
            self.call("review-hint",**opts,rows=select(*cards),draft=draft,ok=False)
        self.call("draft",**opts,rows=select(a,b),draft=d,ok=False)
        self.call("review-hint",**opts,rows=select(a,b),draft=d)
        now = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in now],[d,d,None,None,None])
        self.assertEqual(now[0]["建议"],a["建议"])
        self.assertTrue(all(r["状态"]=="待审核" and r["单独核对"] for r in now[:2]))
        self.call("group-preview",**opts,rows=select(*now[:2]),ok=False)

    def test_alipay_review_hints_keep_raw_direction_and_manual_review(self):
        base = {"交易状态":"交易成功","收/支":"不计收支","交易分类":"投资理财",
                "商品说明":"余额宝-2025.01.31-收益发放","收/付款方式":"余额宝"}
        def income(n, **kw):
            return sample(n,"模拟基金",direction="不计收支",raw={**base,**kw},proposal=[],
                          summary="理财收益发放",amount_cents=2)
        def toll(n, product):
            return sample(n,"支付宝",raw={"交易状态":"交易成功","收/支":"支出","商品说明":product},
                          proposal=[],issues=["核对用途"])
        self.stage([income(3),income(4),income(5,商品说明="余额宝-自动转入"),
                    toll(6,"ETC通行费"),toll(7,"停车费")],source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        a,b,transfer,etc,parking = self.call(**opts)["items"]
        profit = {"性质":"收入","一级分类":"投资收益","说明":"核对到账记录"}
        road = {"性质":"支出","一级分类":"出行","二级分类":"ETC通行费","说明":"核对行程"}
        original = self.sql("SELECT * FROM review_items")
        before = self.book.path.read_bytes()
        for rows, draft in [(select(a,transfer),profit),(select(etc,parking),road),
                            (select(etc),dict(road,支出用途="家庭共同开支")),
                            (select(a),dict(profit,一级分类="工资")),(select(a),dict(profit,说明="")),
                            (select(a),dict(profit,操作="通过"))]:
            self.call("review-hint",**opts,rows=rows,draft=draft,ok=False)
        self.call("review-hint",rows=select(a),draft=profit,ok=False)
        self.call("draft",**opts,rows=select(etc),draft=road,ok=False)
        self.call("review-hint",**opts,rows=select(a,b),draft=profit)
        self.call("review-hint",**opts,rows=select(etc),draft=road)
        self.call("review-hint",**opts,rows=select(a),draft=profit,ok=False)
        now = self.call(**opts)["items"]
        self.assertEqual([x["草稿"] for x in now],[profit,profit,None,road,None])
        for i in [0,1,3]:
            item = now[i]
            self.assertTrue(item["单独核对"] and item["批审限制"])
            self.call("group-preview",**opts,rows=select(item),ok=False)
            self.call("review-hint",**opts,rows=select(item),draft=item["草稿"],ok=False)
        self.assertEqual(original,self.sql("SELECT * FROM review_items"))
        self.assertEqual(before,self.book.path.read_bytes())
        self.call("draft",**opts,rows=select(*now[:2]),draft=None)
        self.assertIsNone(self.call(**opts)["items"][0]["草稿"])

    def test_equal_tolls_keep_both_warnings_and_require_individual_review(self):
        def toll(n, **fields):
            raw = {"交易状态":"交易成功", "收/支":"支出", "商品说明":"ETC通行费",
                   "收/付款方式":"花呗", **fields}
            return sample(n, "支付宝", raw=raw, amount_cents=1350, proposal=[], issues=["核实行程"])
        self.stage([toll(3), toll(4), toll(5, 交易状态="交易关闭"), toll(6, 商品说明="其他")],
                   source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        a,b,closed,other = self.call(**opts)["items"]
        reasons = a["单独核对"]
        self.assertEqual(len(reasons), 2)
        self.assertIn("同额", reasons[-1])
        road = dict(性质="支出", 一级分类="出行", 二级分类="ETC通行费", 说明="同额另核行程和用途")
        before = self.book.path.read_bytes()
        original = self.sql("SELECT * FROM review_items")
        self.call("review-hint", **opts, rows=select(a,b), draft=road, ok=False)
        for cards,draft,keep in [([a],road,reasons[:1]), ([a,closed],road,reasons),
                                 ([a,other],road,reasons), ([a],dict(road,二级分类="停车"),reasons),
                                 ([a],dict(road,支出用途="家庭共同开支"),reasons)]:
            self.call("review-hint", **opts, rows=select(*cards), draft=draft, preserve=keep, ok=False)
        self.call("review-hint", **opts, rows=select(a,b), draft=road, preserve=reasons)
        now = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in now], [road,road,None,None])
        for row in now[:2]:
            self.assertEqual(row["单独核对"], reasons)
            self.assertTrue(row["批审限制"] and row["状态"]=="待审核" and not row["已记编号"])
        self.call("group-preview", **opts, rows=select(*now[:2]), ok=False)
        self.assertEqual(original, self.sql("SELECT * FROM review_items"))
        self.assertEqual(self.book.path.read_bytes(), before)

    def test_trip_refines_only_explicitly_selected_unassigned_tolls_on_one_day(self):
        def toll(n, day, amount):
            at = f"2025-02-{day:02d} 10:0{n}:00"
            raw = {"交易状态":"交易成功", "收/支":"支出", "商品说明":"ETC通行费",
                   "交易时间":at, "收/付款方式":"花呗"}
            return sample(n, "支付宝", raw=raw, at=at, amount_cents=amount, proposal=[])
        self.stage([toll(3,1,710), toll(4,1,820), toll(5,1,820), toll(6,2,930)], source="支付宝导入")
        opts = {"batch":"ALI-0001"}
        before = self.book.path.read_bytes()
        original = self.sql("SELECT * FROM review_items")
        a,b,c,d = self.call(**opts)["items"]
        road = dict(性质="支出", 一级分类="出行", 二级分类="ETC通行费", 说明="待核行程")
        trip = dict(road, 支出用途="公司代报销", 项目="出差 · 2025年02月01日", 说明="同日出差，待报销")
        def mark(rows, draft, keep=None, ok=True):
            self.call("review-hint", **opts, rows=select(*rows), draft=draft, preserve=keep, ok=ok)
        mark([a], trip, a["单独核对"], False)
        mark([a,d], road)
        mark([b,c], road, b["单独核对"])
        a,b,c,d = self.call(**opts)["items"]
        mark([a,d], trip, a["单独核对"], False)
        mark([b,c], trip, a["单独核对"], False)
        mark([a], trip, ok=False)
        for extra in ({"支出用途":"家庭共同开支"}, {"金额":"8.20"}, {"二级分类":"停车"}):
            mark([a], {**trip, **extra}, a["单独核对"], False)
        mark([a], trip, a["单独核对"])
        mark([b,c], trip, b["单独核对"])
        now = self.call(**opts)["items"]
        self.assertEqual([r["草稿"] for r in now], [trip,trip,trip,road])
        self.assertEqual(now[-1],d)
        for old,row in zip((a,b,c),now):
            self.assertEqual(row["单独核对"], old["单独核对"])
            self.assertTrue(row["批审限制"] and row["状态"]=="待审核" and not row["已记编号"])
        mark([now[0]], trip, a["单独核对"], False)
        self.call("group-preview", **opts, rows=select(*now[:3]), ok=False)
        self.assertEqual(original, self.sql("SELECT * FROM review_items"))
        self.assertEqual(before, self.book.path.read_bytes())

    def test_reimport_counts_once_pending_only(self):
        self.stage([{**sample(1),"row_no":50}, {**sample(1),"row_no":51}])
        original = self.call()["items"]
        self.assertEqual(2,len(original))
        repeat, = self.call(batch="WX-0002")["items"]
        self.assertEqual(repeat["批次"],"WX-0001")
        self.assertTrue(repeat["重复"] and repeat["单独核对"])
        self.call("draft",batch="WX-0002",rows=select(repeat),draft={"性质":"支出"},ok=False)
        draft = {"性质":"支出","一级分类":"吃","支出用途":"家庭共同开支"}
        self.call("draft",rows=select(original[0]),draft=draft)
        pending = self.call()["items"][0]
        self.assertEqual(pending["草稿"],draft)
        self.call("commit",batch="WX-0001",version=pending["版本"],decision={"编号":1,"操作":"排除","说明":"模拟排除"})
        self.assertEqual(1,len(self.call()["items"]))
        self.call("draft",rows=select(pending),draft=None,ok=False)
        done = self.call("detail",batch="WX-0001")["items"][0]
        self.assertIsNone(done["草稿"])
        self.assertEqual("已排除",done["状态"])
