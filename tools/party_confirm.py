"""Prepare and confirm a checked set of ordinary merchant payments as one review."""
import _bootstrap  # noqa: F401
import hashlib
import hmac
import json
import re
from time import time
from types import SimpleNamespace

import ledger
import party_drafts
from accounting import COMPANY, EMPTY, account_name, money, require
from alipay_reader import ACCOUNTS
from sources import ALIPAY, WECHAT, card_from_export, purchase_details
from storage import cents, yuan
from wechat_reader import _account as wechat_account


# Only the importers' ordinary category questions can be answered by a shared
# note. New or unrecognised warnings always go through individual review.
CATEGORY_QUESTIONS = {
    "核对商品用途、所属账本及支出分类。",
    "请核对京东订单的实际商品与品类，暂按日用购物建议。",
    "请核对具体购买项目、消费分类及支出用途。",
    "核对实际商品、用途及支出分类。",
}
MERCHANT_CATEGORIES = {
    "餐饮美食", "餐饮外卖", "餐饮", "日用百货", "交通出行", "爱车养车", "服饰装扮",
    "美容美发", "母婴亲子", "宠物", "运动户外", "文化休闲", "生活服务", "家居家装",
    "数码电器", "医疗健康", "酒店旅游", "教育培训", "保险", "快递物流",
}
TTL = 600


def _payment_account(card):
    raw = card["原始"]
    if card["来源"] == WECHAT and raw.get("交易类型") == "商户消费" and raw.get("当前状态") == "支付成功":
        return wechat_account(raw.get("支付方式"))
    if (card["来源"] == ALIPAY and raw.get("交易分类") in MERCHANT_CATEGORIES
            and raw.get("交易状态") in ("交易成功", "支付成功")):
        name = raw.get("收/付款方式")
        return ACCOUNTS.get(name) or card_from_export(name)
    return None


def _line(card, draft):
    key, raw, suggestions = card["编号"], card["原始"], card["建议"]
    individual = f"第 {key} 笔请单独核对"
    require(card["草稿"] == draft, f"第 {key} 笔的分类草稿不同，请分别处理")
    require(card["状态"] == "待审核" and card["方向"] == raw.get("收/支") == "支出"
            and not card["单独核对"], individual)
    account = _payment_account(card)
    require(account, individual + "，仅能批量确认付款账户明确且支付成功的商户消费")
    context = " ".join(raw.get(k, "") for k in ("交易类型", "交易分类", "商品", "商品说明", "备注"))
    require(not re.search("转账|转帐|还款|借款|贷款|提现|充值|红包|代付|理财|申购|赎回|退[回货款]|冲正", context),
            individual + "，涉及资金往来或退款")
    allowed = CATEGORY_QUESTIONS | {"请补齐或核对支出用途。", "请核实交易类型，填写分录及实际账户。"}
    require(set(card["疑点"]) <= allowed, individual + "，尚有分类以外的疑点")
    note = draft.get("说明", "").strip()
    require(note or (not card["需说明"] and suggestions), f"请在分类草稿中补充第 {key} 笔的核实说明")
    details = purchase_details(raw)
    require("商户" in details and "备注" in details, individual + "，商品或商户信息不完整")
    amount = money(card["金额"])
    require(money(raw.get("金额(元)") or raw.get("金额")) == amount, individual + "，原始金额不符")
    line = {"类型":"支出", "金额":f"{amount:.2f}", "账户":account, "支出用途":draft["支出用途"],
            "一级分类":draft["一级分类"], **details}
    if suggestions:
        suggested = suggestions[0]
        # Reconstruct from the source. Only a matching subcategory can be carried
        # over, never a flag, override, or arbitrary field from a stored proposal.
        require(len(suggestions) == 1 and suggested.get("类型") == "支出"
                and account_name(suggested.get("账户")) == account
                and money(suggested.get("金额")) == amount
                and suggested.get("一级分类") == draft["一级分类"]
                and suggested.get("支出用途", draft["支出用途"]) == draft["支出用途"],
                individual + "，草稿和原始建议不一致")
        sub = suggested.get("二级分类")
        if sub and sub != EMPTY:
            line["二级分类"] = sub
    if draft.get("二级分类"):
        line["二级分类"] = draft["二级分类"]
    if draft.get("项目"):
        line["项目"] = draft["项目"]
    if draft["支出用途"] == COMPANY:
        line["不计预算"] = "是"
        if draft.get("报销账户"):
            line["备注"] += " · 报销账户 · " + draft["报销账户"]
    return {"编号":key, "分录":line, "说明":note}


def _expense_draft(card):
    draft = card.get("草稿")
    require(draft and draft.get("性质") == "支出" and draft.get("支出用途") and draft.get("一级分类"),
            "请先保存相同的支出草稿，填写支出用途和一级分类")
    return party_drafts.validate(draft, "支出")


def block_reason(card):
    """Optional UI hint only. The actual submission rechecks the whole group."""
    try:
        _line(card, _expense_draft(card))
    except ValueError as error:
        return str(error)
    return ""


def _token(db, req, lines, now):
    # Each bridge call runs in a separate process. Bind the preview to the exact
    # catalog snapshot without storing a ticket or writing on the preview path.
    clock = now
    if req["op"] == "group-commit":
        token = req.get("token")
        require(isinstance(token, str) and re.fullmatch(r"[0-9]{1,12}\.[0-9a-f]{64}", token),
                "请先预览整组支出，再确认入账")
        clock = int(token.partition(".")[0])
        require(0 <= now - clock <= TTL, "批量预览已过期，请重新预览")
    revision = db.execute("SELECT MAX(seq) FROM change_logs").fetchone()[0]
    payload = json.dumps(["merchant-review-v1", req["scope"], req.get("batch"), req["rows"],
                          lines, clock, revision], sort_keys=True, ensure_ascii=False).encode("utf8")
    key = hashlib.sha256(db.serialize(name="imports")).digest()
    return f"{clock}." + hmac.digest(key, payload, "sha256").hex()


def _apply(db, req):
    from plugin_bridge import selected_cards

    cards = selected_cards(db, req)
    require(cards, "请先勾选待审核支出")
    draft = _expense_draft(cards[0])
    lines = [_line(card, draft) for card in cards]
    preview = req["op"] == "group-preview"
    token = _token(db, req, lines, int(time()))
    require(preview or hmac.compare_digest(token, req["token"]), "勾选范围或账单已变化，请重新预览")
    decisions = [{**line, "操作":"通过", "分录":[line["分录"]]} for line in lines]
    result = ledger.apply_request(db, SimpleNamespace(command="review"), decisions, preview)
    require(len(result["审核结果"]) == len(lines) and all(r["状态"] == "已入账" for r in result["审核结果"]),
            "批量审核结果不完整，未保存")
    total = sum(cents(row["分录"]["金额"]) for row in lines)
    return {"ok":True, "count":len(lines), "amount":f"{yuan(total):.2f}", "token":token, "lines":lines}


def handle(book, req):
    from plugin_bridge import _book, _commit, _preview

    op = req.get("op")
    require(op in ("group-preview", "group-commit"), "不支持的批量操作")
    allowed = {"op", "scope", "batch", "rows"}
    if op == "group-commit":
        allowed.add("token")
    require(set(req) <= allowed, "批量审核只使用已保存的分类草稿")
    require(book.home == _book(req.get("scope")).home and book.catalog.is_file(), "请核对导入记录库")
    return (_preview if op == "group-preview" else _commit)(book, req, apply=_apply)
