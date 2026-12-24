"""Transaction origin describes the path into the ledger, independent of the account."""
import re

from accounting import account_name

MANUAL = "手动记账"
WECHAT = "微信导入"
ALIPAY = "支付宝导入"
IMPORTS = {WECHAT: "WX", ALIPAY: "ALI"}
ALL = (MANUAL, *IMPORTS)


def canonical(source):
    aliases = {"对话": MANUAL, "手动": MANUAL, "微信支付": WECHAT, "微信": WECHAT, "支付宝": ALIPAY}
    return aliases.get(source, source)


def card_from_export(value):
    name = account_name(value)
    if re.fullmatch(r"[\u4e00-\u9fff]+银行(?:储蓄卡|信用卡)\(\d{4}\)", name):
        return name
    return None


def purchase_details(raw):
    """Retain masked merchant and item details without guessing the expense purpose."""
    details = {}
    for field, text in (("商户", raw.get("交易对方")), ("备注", raw.get("商品说明") or raw.get("商品"))):
        if text and text not in ("/", "—", "****") and not re.search(r"[|<>]|!\[", text):
            details[field] = " ".join(text.split())
    return details
