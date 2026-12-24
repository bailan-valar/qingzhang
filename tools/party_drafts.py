"""Reversible hints on pending import items. Drafts are never posting instructions."""
import _bootstrap  # noqa: F401
from datetime import date
import json
import re

from accounting import CATEGORIES, COMPANY, PURPOSES, TRANSFERS, missing_details, money, require
from alipay_reader import ACCOUNTS
from sources import ALIPAY, card_from_export


PLATFORM = "对方缺失、已脱敏或只有平台名称"
NON_FLOW = "原表未列入收支或方向不明"
SAME_AMOUNT = "存在同额往来或疑似重复"
CHECK_STATUS = "交易状态待确认"
MIXED_PAYMENT = "组合付款，请核对实际扣款、红包或优惠抵扣金额"
REFUND_REVIEW = "退款或回款需核对原单"
TOP_UP_REVIEW = "充值与后续消费需核对，避免重复计费"
POCKET_WITH_COUPON = re.compile(r"支付宝小荷包\([^()&＆+＋]+\)&红包")


def public_name(text):
    """A contact handle can also appear in place of the counterparty's name."""
    return re.sub(r"[\w.+-]+@[\w.-]+|wxid_[a-z0-9_-]+|\d(?:[ \-]?\d){7,}", "****", text, flags=re.I)


def load(db):
    """An unmodified catalog needs no migration and remains strictly read-only."""
    if not db.execute("SELECT 1 FROM imports.sqlite_master WHERE type='table' AND name='party_drafts'").fetchone():
        return {}
    return {item: (revision, json.loads(data) if data else None)
            for item, revision, data in db.execute("SELECT item_id, revision, draft_json FROM imports.party_drafts")}


def save(db, ids, draft):
    # Tombstones invalidate clients that saw the row before a save followed by a clear.
    db.execute("""CREATE TABLE IF NOT EXISTS imports.party_drafts(
        item_id INTEGER PRIMARY KEY REFERENCES review_items(id),
        revision INTEGER NOT NULL CHECK(revision>0),
        draft_json TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT""")
    data = json.dumps(draft, ensure_ascii=False, sort_keys=True) if draft is not None else None
    db.executemany("""INSERT INTO imports.party_drafts(item_id,revision,draft_json)
                      VALUES(?,1,?) ON CONFLICT(item_id) DO UPDATE SET
                      revision=revision+1, draft_json=excluded.draft_json, updated_at=CURRENT_TIMESTAMP""",
                   ((key, data) for key in ids))


def validate(draft, direction):
    accounts = {"转出账户", "转入账户"}
    require(isinstance(draft, dict) and set(draft) <= {"性质","支出用途","一级分类","二级分类","项目","说明","报销账户", *accounts},
            "请检查分类草稿的字段")
    kind = draft.get("性质")
    require(kind in ("支出","收入","转账","借款","还款"), "请选择分类性质")
    if kind in ("收入", "支出"):
        require(direction == kind, "收支方向与选择的性质不一致")
    if kind != "支出":
        require(not {"支出用途", "一级分类", "二级分类", "项目"}.intersection(draft), "只有支出草稿可以指定用途、分类和项目")
    if "报销账户" in draft:
        require(kind == "支出" and draft.get("支出用途") == COMPANY,
                "仅公司代报销的支出可以注明报销账户")
    if accounts.intersection(draft):
        require(kind in TRANSFERS and not missing_details({"类型":kind, **draft}),
                "转账或还款草稿请同时填写两个不同的实际账户")
    for key, values in (("支出用途", PURPOSES), ("一级分类", CATEGORIES)):
        if key in draft:
            require(isinstance(draft[key], str) and draft[key] in values, f"请检查{key}")
    if "二级分类" in draft:
        require("一级分类" in draft, "填写二级分类前请选择一级分类")
    for field in ("二级分类", "项目", "报销账户", *accounts):
        if field in draft:
            value = draft[field]
            require(isinstance(value, str) and value.strip()==value and value not in ("","—","/","-")
                    and not re.search(r"[\x00-\x1f|<>]|!\[", value) and public_name(value)==value,
                    f"{field}请使用单行名称，不要填写账号或订单号")
    _check_note(draft.get("说明", ""))
    return draft


def _check_note(note):
    require(isinstance(note, str) and len(note) <= 1000 and "\0" not in note, "分类说明限 1000 字以内")
    require(public_name(note) == note, "请勿在分类说明中填写账号、手机号或订单号")


def _pocket_accounts(card, reasons):
    """For a withdrawal Alipay's payment field names the receiving account."""
    raw = card["原始"]
    pocket = re.sub(r"\?{2,}", "", raw.get("交易对方", ""))
    require(re.fullmatch(r"支付宝小荷包\([^()?＊*]+\)", pocket),
            "请核对小荷包名称和归属")
    payment = raw.get("收/付款方式", "")
    bank = card_from_export(payment)
    if bank and bank.startswith("中国农业银行储蓄卡("):
        bank = bank.removeprefix("中国")
    product = raw.get("商品说明")
    facts = (card["方向"], raw.get("交易分类"), raw.get("交易状态"), reasons)
    if product in ("支付宝小荷包-自动攒", "支付宝小荷包-转入"):
        if facts == ("支出", "账户存取", "交易成功", {SAME_AMOUNT}) and bank:
            return bank, pocket
    elif product == "支付宝小荷包-转出到余额":
        if facts == ("收入", "账户存取", "交易成功", {SAME_AMOUNT}) and payment == "账户余额":
            return pocket, "支付宝余额"
    elif product == "支付宝小荷包-转出到银行卡":
        if facts == ("收入", "转账红包", "提现成功", {CHECK_STATUS}) and bank:
            return pocket, bank
    require(False, "请单独核对小荷包的交易方向、状态和实际账户")


def _transfer_hint(card, draft, reasons):
    """Require both ends to match the product, retaining individual review flags."""
    raw = card["原始"]
    payment = raw.get("收/付款方式", "")
    source = ACCOUNTS.get(payment) or card_from_export(payment)
    party, product = raw.get("交易对方"), raw.get("商品说明", "")
    require(not card["建议"], "已有建议分录，请单独核对")
    if card["方向"] == "不计收支":
        deposit = (party == "余额宝" and raw.get("交易分类") == "投资理财"
                   and raw.get("交易状态") == "交易成功" and (
                       (product in ("余额宝-自动转入", "余额宝-单次转入") and reasons == {NON_FLOW})
                       or (product == "转账收款到余额宝" and payment == "账户余额"
                           and reasons == {NON_FLOW, SAME_AMOUNT})))
        repayment = (party == "花呗" and raw.get("交易分类") == "信用借还"
                     and raw.get("交易状态") == "还款成功"
                     and re.fullmatch(r"花呗(?:主动|自动)还款-\d{4}年\d{1,2}月账单", product)
                     and (reasons == {NON_FLOW, CHECK_STATUS}
                          or (product.startswith("花呗主动还款") and
                              reasons == {NON_FLOW, CHECK_STATUS, SAME_AMOUNT})))
        require((deposit or repayment) and source, "请单独核对转账来源、商品、状态和付款账户")
        target = party
    else:
        source, target = _pocket_accounts(card, reasons)
    validate(draft, card["方向"])
    require(draft.get("转出账户") == source and draft.get("转入账户") == target,
            "转出和转入账户须与原始付款方式和商品一致")


def _pending_hint(card, draft, reasons, reference=None):
    """Record the known classification only. Warnings stay on every review card."""
    raw = card["原始"]
    require(raw.get("交易状态") == "交易成功" and not card.get("关联退款")
            and not card.get("关联原单"), "交易状态和退款需另行核对")
    payment = raw.get("收/付款方式", "")
    product = raw.get("商品说明", "")
    if (card["方向"] == "不计收支" and draft.get("性质") == "支出"
            and POCKET_WITH_COUPON.fullmatch(payment)):
        # Only label the purchase. The export does not establish a personal debit.
        require(reasons == {NON_FLOW, MIXED_PAYMENT} and not card["建议"] and reference is None
                and raw.get("交易分类") == "日用百货" and product.endswith("消费")
                and set(draft) == {"性质", "支出用途", "一级分类", "二级分类", "说明"},
                "小荷包消费仅可标注用途和分类，实付账户和红包抵扣需单独核对")
        validate(draft, "支出")
        return
    validate(draft, card["方向"])
    if reasons == {TOP_UP_REVIEW} and reference is None:
        # Classification can be decided before the later use of a top-up is reconciled.
        require(card["方向"] == draft["性质"] == "支出" and not card["建议"]
                and raw.get("交易分类") == "商业服务" and product.endswith("充值")
                and (ACCOUNTS.get(payment) or card_from_export(payment))
                and draft.get("支出用途") and draft.get("一级分类") and draft.get("二级分类"),
                "请核对充值用途、分类和付款账户")
        return
    if reference is not None:
        # Reuse only the account pair from an explicitly selected, undiscounted
        # purchase of this service. No settlement amount comes from that purchase.
        other = reference["原始"]
        prior = reference.get("草稿") or {}
        method = other.get("收/付款方式", "")
        source = ACCOUNTS.get(method) or card_from_export(method)
        require(reasons == {MIXED_PAYMENT} and card["方向"] == reference["方向"] == "支出"
                and not card["建议"] and not reference["建议"] and not reference["单独核对"]
                and reference["来源"] == card["来源"] and reference["批次"] == card["批次"]
                and other.get("交易状态") == "交易成功" and product and source
                and all(raw.get(k) == other.get(k) for k in ("交易对方","商品说明","交易分类"))
                and payment == method + "&到店支付立减券"
                and draft["性质"] == prior.get("性质") == "转账"
                and draft.get("转出账户") == prior.get("转出账户") == source
                and draft.get("转入账户") == prior.get("转入账户"),
                "请核对参照记录的商品、付款方式和转账账户")
        return
    if draft["性质"] == "转账":
        # The two accounts are known. The promotional credit is not a cash amount.
        bank = card_from_export(payment.removesuffix("&红包"))
        require(reasons == {NON_FLOW, MIXED_PAYMENT} and card["方向"] == "不计收支"
                and not card["建议"] and raw.get("交易分类") == "投资理财"
                and raw.get("交易对方") == "余额宝" and product == "余额宝-单次转入"
                and payment.endswith("&红包") and bank and "储蓄卡" in bank
                and draft.get("转出账户") == bank and draft.get("转入账户") == "余额宝",
                "请核对储蓄卡、红包和余额宝实际到账")
        return
    require(draft["性质"] == "支出" and card["摘要"] != "支付宝资金往来" and draft.get("支出用途")
            and draft.get("一级分类") and draft.get("二级分类")
            and reasons.intersection({SAME_AMOUNT, MIXED_PAYMENT})
            and reasons <= {SAME_AMOUNT, MIXED_PAYMENT, PLATFORM},
            "只可标记已核实用途的同额或组合付款支出")
    parts = re.split(r"[&＆+＋]", payment)
    source = ACCOUNTS.get(parts[0]) or card_from_export(parts[0])
    require(source and product and (len(parts) == 1 or
            (len(parts) == 2 and MIXED_PAYMENT in reasons
             and re.fullmatch(r"到店支付立减券|支付宝立减|(?:[\u4e00-\u9fff]+银行)?(?:立减金|立减券|红包)", parts[1]))),
            "请单独核对付款账户和抵扣方式")
    if PLATFORM in reasons:
        require(raw.get("交易对方") == "支付宝" and re.search("停车费|停车缴费", product)
                and draft["一级分类"] == "出行" and draft["二级分类"] == "停车",
                "平台代收需核对具体商品")
    require(len(card["建议"]) <= 1 and all(
        p.get("类型") == "支出" and p.get("账户") == source and money(p["金额"]) == money(card["金额"])
        and all(not p.get(k) or p[k] == draft.get(k) for k in ("一级分类","二级分类","支出用途","项目"))
        for p in card["建议"]), "请核对原建议中的金额、账户和分类")


def validate_hint(card, draft, *, preserve=None, reference=None):
    """Keep individual review mandatory even when the product is identifiable."""
    raw = card["原始"]
    reasons = set(card["单独核对"])
    require(card["来源"] == ALIPAY and card["状态"] == "待审核" and not card["重复"]
            and raw.get("收/支") == card["方向"] and isinstance(draft, dict),
            "仅可标注方向与原表一致、未重复导入的待审核记录")
    note = draft.get("说明", "")
    _check_note(note)
    require(note.strip(), "请说明已确认的分类和待核对事项")
    if (card["方向"] == "支出" and raw.get("交易对方") == "支付宝"
            and raw.get("商品说明") == "ETC通行费"):
        require(reasons in ({PLATFORM}, {PLATFORM, SAME_AMOUNT})
                and reference is None and not card["建议"]
                and raw.get("交易状态") == "交易成功"
                and not card.get("关联退款") and not card.get("关联原单"),
                "请单独核对通行费的状态、建议和退款")
        category = {"性质":"支出", "一级分类":"出行", "二级分类":"ETC通行费"}
        prior = card["草稿"]
        if prior:
            # An explicit day trip can refine a category-only draft once.
            # Never infer a trip from a matching date or settle a duplicate flag.
            day = card["日期"][:10]
            project = date.fromisoformat(day).strftime("出差 · %Y年%m月%d日")
            require(preserve == card["单独核对"] and raw.get("交易时间", "")[:10] == day
                    and prior == dict(category, 说明=prior.get("说明"))
                    and draft == dict(category, 说明=note, 支出用途=COMPANY, 项目=project),
                    "仅可为尚未指定用途的通行费补充当日出差及公司代报销，需保留核对提示")
            validate(draft, card["方向"])
            return
        expected = card["单独核对"] if SAME_AMOUNT in reasons else None
        require(preserve == expected and draft == dict(category, 说明=note),
                "请先标注通行费分类并保留原核对提示")
        return
    require(not card["草稿"], "已有分类草稿，请先核对原标注")
    if preserve is not None or reference is not None:
        require(preserve and preserve == card["单独核对"], "核对提示有变化，请刷新后逐组确认")
        return _pending_hint(card, draft, reasons, reference)
    if card.get("关联退款"):
        # A purpose can be known before a coupon split or refund has been settled.
        # Keep the original amount, accounts, linked refunds and manual checks intact.
        require(card["方向"] == "支出" and raw.get("交易状态") in ("交易成功", "支付成功")
                and not card["建议"] and REFUND_REVIEW in reasons
                and reasons <= {REFUND_REVIEW, SAME_AMOUNT, MIXED_PAYMENT}
                and all(r["状态"] == "待审核" for r in card["关联退款"]),
                "请单独核对原支出的交易状态和关联退款")
        validate(draft, card["方向"])
        require(draft.get("性质") == "支出" and draft.get("支出用途")
                and draft.get("一级分类") and draft.get("二级分类"),
                "有关联退款的原支出需指定分类和用途")
        return
    if draft.get("性质") == "转账":
        return _transfer_hint(card, draft, reasons)
    require(raw.get("交易状态") == "交易成功", "原表交易未成功，请单独核对")
    if (card["方向"] == "支出" and reasons == {SAME_AMOUNT} and not card["建议"]
            and draft.get("性质") == "支出"):
        # Classification never resolves a same-amount warning or approves payment.
        payment = raw.get("收/付款方式", "")
        product = raw.get("商品说明", "")
        party = raw.get("交易对方")
        software = (party == "App Store & Apple Music" and product.startswith(party)
                    and raw.get("交易分类") == "文化休闲")
        recharge = (party == "阿里云" and product.startswith(("充值:阿里云服务购买", "充值：阿里云服务购买"))
                    and draft.get("支出用途") == COMPANY and draft.get("报销账户"))
        require((software or recharge) and (ACCOUNTS.get(payment) or card_from_export(payment))
                and draft.get("一级分类") and draft.get("二级分类"),
                "请单独核对同额支出、商品与实际扣款账户")
        validate(draft, card["方向"])
        return
    if (card["方向"] == "支出" and reasons == {PLATFORM}
            and raw.get("交易对方") == "支付宝"
            and re.search("停车费|停车缴费", raw.get("商品说明", ""))):
        # An export category may describe the venue instead of the parking fee.
        # Retain the original suggestion and the individual-review flag.
        suggestions = card["建议"]
        require(len(suggestions) <= 1 and all(
            p.get("类型") == "支出" and p.get("账户") == raw.get("收/付款方式")
            and money(p.get("金额")) == money(card["金额"]) for p in suggestions),
            "请单独核对停车费的原始分录")
        require(draft.get("支出用途") in PURPOSES and draft == {
            "性质":"支出", "一级分类":"出行", "二级分类":"停车",
            "支出用途":draft["支出用途"], "说明":note},
            "停车费标注需指定支出用途并保留单独核对")
        return
    require(not card["建议"], "已有建议分录，请单独核对")
    require(card["方向"] == "不计收支" and NON_FLOW in reasons and reasons <= {NON_FLOW, SAME_AMOUNT}
            and card["摘要"] == "理财收益发放" and raw.get("交易分类") == "投资理财"
            and raw.get("收/付款方式") == "余额宝"
            and re.fullmatch(r"余额宝-\d{4}\.\d{1,2}\.\d{1,2}-收益发放", raw.get("商品说明", ""))
            and draft == {"性质":"收入", "一级分类":"投资收益", "说明":note},
            "请单独核对该记录的原始方向、交易性质和到账情况")


def duplicate_ids(db):
    """Check the whole library, including adjacent dates, even in a single batch view."""
    hits = {r[0] for r in db.execute("""
        SELECT i.id FROM imports.review_items i WHERE i.status='待审核' AND EXISTS (
          SELECT 1 FROM transactions t WHERE t.voided=0 AND t.amount_cents=i.amount_cents
            AND t.day=substr(i.occurred,1,10) AND t.kind=i.direction)""")}
    seen = {}
    for key, at, cents, raw in db.execute("""SELECT id, occurred, amount_cents, raw_json
             FROM imports.review_items WHERE status!='已排除' ORDER BY occurred,id"""):
        party = (json.loads(raw).get("交易对方") or "").strip()
        if not party:
            continue
        day = date.fromisoformat(at[:10]).toordinal()
        previous = seen.get((party,cents))
        if previous and day-previous[0] <= 1:
            hits.update((previous[1],key))
        seen[party,cents] = day,key
    return hits


def reasons(card, raw, duplicates):
    """Only non-ambiguous records can receive a shared draft. Keep original flags intact."""
    reasons = []
    if card.get("金额") == "0.00":
        reasons.append("零元记录仅供核对，不可入账")
    party = (card["原始"].get("交易对方") or "").strip()
    if (not party or party in ("—","-","/","未知","待确认","未提供","未命名","无","其他","个人","对方",
                               "发出群红包","发出红包","微信红包","微信支付","支付宝","微信")
            or re.search(r"[*＊•●…]|^[\W_]+$", party) or party.lower() in ("null","none","n/a")):
        reasons.append(PLATFORM)
    if card["方向"] not in ("收入","支出"):
        reasons.append(NON_FLOW)
    status = [raw[k] for k in ("当前状态", "交易状态") if k in raw]
    if any(s not in ("支付成功","交易成功","已存入零钱","对方已收钱","已到账","收款成功") for s in status):
        reasons.append(CHECK_STATUS)
    if raw.get("收/支") and raw["收/支"] != card["方向"] and card["方向"] in ("收入","支出"):
        reasons.append("方向与原表不一致")
    payment = raw.get("收/付款方式") or raw.get("支付方式") or ""
    pocket_discount = card["方向"] == "不计收支" and POCKET_WITH_COUPON.fullmatch(payment)
    check_payment = card["方向"] == "支出" or raw.get("商品说明") == "余额宝-单次转入"
    if pocket_discount or (check_payment and re.search(r"\S\s*[&＆+＋]\s*\S", payment)):
        reasons.append(MIXED_PAYMENT)
    notes = " ".join(card["疑点"])
    context = " ".join([card["摘要"], notes, *[str(raw.get(k,"")) for k in
                        ("交易类型","交易分类","当前状态","交易状态","商品","商品说明","备注")]])
    if card.get("关联退款") or re.search("退款|退回|退还|退货|冲正|撤销|报销回款", context) or any(
            line.get("类型") in ("退款","报销回款") for line in card["建议"]):
        reasons.append(REFUND_REVIEW)
    if len(card["建议"]) > 1 or re.search("拆分|多类商品", context):
        reasons.append("涉及多项明细，请逐笔核对")
    if card["重复"]:
        reasons.append("重复导入，请核对原记录")
    # A warning about counting a subsequent purchase twice is not a duplicate match.
    if "充值与后续实际消费" in notes:
        reasons.append(TOP_UP_REVIEW)
        notes = notes.replace("避免在购买资源包时重复计算", "")
    if card["编号"] in duplicates or re.search("同额|重复|已记过", notes):
        reasons.append(SAME_AMOUNT)
    return reasons
