"use strict";

// The review bridge owns identity, source, date and posting. Only send editable fields.
const types = ["支出", "收入", "转账", "还款", "退款", "报销回款"];
const purposes = ["公司代报销", "个人日常支出", "家庭共同开支", "fucking money"];
const subcategories = {
  吃: ["日常吃喝", "餐饮外卖", "买菜生鲜", "零食饮料"],
  出行: ["停车", "打车", "公共交通", "火车机票", "加油"],
  住: ["房租", "水电燃气", "物业", "家居装修"],
  日用购物: ["超市日用", "服饰", "数码"],
  健康: ["医疗", "药", "健身运动"],
  娱乐文化: ["电影演出", "门票", "会员订阅", "游戏"],
  人情往来: ["红包", "转账给个人", "送礼"],
  工作: ["差旅", "办公", "招待", "培训"],
  金融费用: ["还贷利息", "手续费", "税费", "保险"],
  其他: ["快递运费"]
};
const accountChoices = ["微信零钱", "微信零钱通", "支付宝余额", "余额宝", "花呗", "现金"];
const accountField = {list: accountChoices, placeholder: "必填，账户名或卡尾号"};
let uid = 0;

function accountOf(raw) {
  const payment = String(raw["支付方式"] || raw["收/付款方式"] || "").trim();
  if (raw["当前状态"] === "已存入零钱" || payment === "零钱") return "微信零钱";
  if (payment === "零钱通") return "微信零钱通";
  if (payment === "余额" || payment === "账户余额") return "支付宝余额";
  if (accountChoices.includes(payment) || /(?:储蓄卡|信用卡)[(（]\d{4}[)）]$/.test(payment)) return payment;
  return "";
}

function cents(value) {
  const s = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s)) return null;
  const [integer, tail = ""] = s.replace(/,/g, "").split(".");
  if (integer.length > 16) return null;
  const n = BigInt(integer) * 100n + BigInt(tail.padEnd(2, "0"));
  return n > 0n ? n : null;
}

function yuan(n) {
  return String(n / 100n) + "." + String(n % 100n).padStart(2, "0");
}

function element(parent, tag, cls = "", text = "") {
  const el = parent.ownerDocument.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  parent.appendChild(el);
  return el;
}

function field(parent, title, value, options = {}) {
  const label = element(parent, "label", "pli-editor-field" + (options.wide ? " pli-editor-wide" : ""));
  element(label, "span", "", title);
  const input = element(label, options.select ? "select" : "input");
  input.setAttribute("aria-label", title);
  if (options.select) {
    if (options.placeholder) element(input, "option", "", options.placeholder).value = "";
    for (const option of options.select) element(input, "option", "", option).value = option;
  } else {
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = options.placeholder || "选填";
    if (options.list) {
      const list = element(label, "datalist");
      list.id = "pli-suggestions-" + ++uid;
      input.setAttribute("list", list.id);
      input.populate = values => {
        list.replaceChildren();
        for (const option of values) element(list, "option").value = option;
      };
      input.populate(options.list);
    }
  }
  input.value = value && value !== "—" ? value : "";
  return input;
}

function check(parent, text, checked = false) {
  const label = element(parent, "label", "pli-editor-check");
  const box = element(label, "input");
  box.type = "checkbox";
  box.checked = checked;
  element(label, "span", "", text);
  return box;
}

function invalid(input, message) {
  const details = input.closest("details");
  if (details) details.open = true;
  input.setAttribute("aria-invalid", "true");
  input.focus();
  throw new Error(message);
}

function mountEditor(root, item, categories, onChange = () => {}) {
  const scope = element(root, "div", "pli-editor");
  const original = cents(item["金额"]);
  const account = accountOf(item["原始"] || {});
  const direction = item["方向"];
  const suggested = item["建议"]?.length ? item["建议"] : [{
    类型: ["收入", "支出"].includes(direction) ? direction : "",
    金额: item["金额"], 账户: account
  }];
  const split = suggested.length > 1;
  const entries = suggested.map((line, index) => {
    const panel = element(scope, "div", "pli-editor-line");
    if (split) element(panel, "div", "pli-editor-index", "分录 " + (index + 1));
    const base = element(panel, "div", "pli-editor-grid");
    const kind = field(base, "类型", line["类型"], {select: types, placeholder: "请选择类型"});
    const amount = field(base, "金额（元）", String(line["金额"] || item["金额"]).replace(/,/g, ""));
    amount.readOnly = !split;
    amount.inputMode = "decimal";
    amount.className = "pli-editor-amount";
    const fields = element(panel, "div", "pli-editor-grid");
    const more = element(panel, "details", "pli-editor-more");
    element(more, "summary", "", "备注与更多信息");
    const extra = element(more, "div", "pli-editor-grid");
    const note = field(extra, "备注", line["备注"], {wide: true, placeholder: "具体事项或补充信息"});
    const merchant = field(extra, "商户", line["商户"]);
    const nature = field(extra, "性质", line["性质"], {select: ["刚性", "弹性", "一次性"], placeholder: "未指定"});
    const project = field(extra, "项目", line["项目"]);
    const exclude = check(extra, "不计预算", line["不计预算"] === "是");
    let refs = {};
    const drafts = new Map();
    let active;
    function changeKind() {
      if (active) drafts.set(active, Object.fromEntries(Object.entries(refs).map(([k,v]) => [k, v.value])));
      fields.replaceChildren();
      refs = {};
      const type = kind.value;
      const transfer = type === "转账" || type === "还款";
      const flow = type === "支出" || type === "收入";
      const previous = active;
      active = transfer ? "转账" : type;
      const initial = (line["类型"] === type || (transfer && ["转账","还款"].includes(line["类型"]))) ? line : {};
      const values = drafts.get(active) || initial;
      const add = (key, title, options = {}, fallback = "") => {
        refs[key] = field(fields, title, values[key] ?? fallback, options);
        return refs[key];
      };
      project.parentElement.hidden = !flow;
      exclude.parentElement.hidden = type !== "支出";
      if (!active) return;
      if (transfer) {
        const fallback = drafts.get(previous)?.["账户"] || line["账户"] || account;
        add("转出账户", "转出账户", accountField, direction === "支出" ? fallback : "");
        add("转入账户", "转入账户", accountField, direction === "收入" ? fallback : "");
      } else if (flow) {
        const main = type === "支出"
          ? add("一级分类", "一级分类", {select: categories, placeholder: "请选择分类"})
          : add("一级分类", "收入分类", {list: ["工资","奖金","红包收入","投资收益","其他收入"], placeholder: "选择或填写"});
        const sub = add("二级分类", "二级分类", {list: subcategories[main.value] || []});
        if (type === "支出") main.addEventListener("change", () => {
          sub.value = "";
          sub.populate(subcategories[main.value] || []);
        });
        if (type === "支出") {
          const purpose = add("支出用途", "支出用途", {select: purposes, placeholder: "请选择支出用途"});
          const syncBudget = () => { exclude.parentElement.hidden = purpose.value === "公司代报销"; };
          purpose.addEventListener("change", syncBudget);
          syncBudget();
        }
        add("账户", type === "支出" ? "付款账户" : "收款账户", {...accountField, wide: type === "收入"}, account);
      } else {
        const reimbursement = type === "报销回款";
        add("原单", reimbursement ? "公司垫付编号" : "原支出编号", {placeholder: "如 b202612-001"});
        add("账户", reimbursement ? "报销到账账户" : "退款到账账户", accountField, account);
      }
    }
    kind.addEventListener("change", changeKind);
    changeKind();
    let duplicate;
    function showDuplicate() {
      if (duplicate) return;
      duplicate = check(panel, "已与原记录核对，确认是另一笔交易");
      duplicate.parentElement.classList.add("pli-editor-duplicate");
      panel.addEventListener("input", e => {
        if (e.target !== duplicate) duplicate.checked = false;
      });
    }
    function read() {
      const type = kind.value;
      if (!type) invalid(kind, "请选择入账类型");
      const n = cents(amount.value);
      if (n === null) invalid(amount, "请填写大于零且不超过两位小数的金额");
      const result = {类型: type, 金额: yuan(n)};
      const activeFields = {...refs, 备注: note, 商户: merchant, 性质: nature};
      if (type === "收入" || type === "支出") activeFields["项目"] = project;
      for (const [key, input] of Object.entries(activeFields)) {
        const value = input.value.trim();
        if (!value || value === "—") continue;
        if (/[\r\n|<>]|!\[/.test(value)) invalid(input, key + "请使用单行纯文本");
        result[key] = value;
      }
      if (refs["一级分类"] && !result["一级分类"]) invalid(refs["一级分类"], "请填写一级分类");
      if (type === "支出" && !purposes.includes(result["支出用途"]))
        invalid(refs["支出用途"], "请选择支出用途");
      for (const key of ["账户", "转出账户", "转入账户"]) {
        if (!refs[key]) continue;
        const value = result[key];
        if (!value || /^(微信|微信支付|支付宝|支付宝支付|未知|待确认|待补充|未说明|[-/])$/.test(value))
          invalid(refs[key], "请填写实际" + refs[key].getAttribute("aria-label") + "，如微信零钱或具体银行卡尾号");
        if (/\d(?:[ -]?\d){10,}/.test(value))
          invalid(refs[key], "账户只需填写名称或卡尾号，请勿填写完整账号");
      }
      if (refs["原单"] && !/^b\d{6}-\d{3,}$/.test(result["原单"] || ""))
        invalid(refs["原单"], type === "报销回款" ? "请填写公司代报销支出的完整编号" : "请填写完整的原支出编号");
      if (result["转出账户"] && result["转出账户"] === result["转入账户"])
        invalid(refs["转入账户"], "转出与转入账户不能相同");
      if (type === "支出" && result["支出用途"] !== "公司代报销" && exclude.checked) result["不计预算"] = "是";
      if (duplicate?.checked) result["确认另笔"] = true;
      return result;
    }
    return {amount, read, showDuplicate};
  });

  const balance = split ? element(scope, "div", "pli-editor-sum") : null;
  function updateTotal() {
    if (!balance || original === null) return;
    const values = entries.map(e => cents(e.amount.value));
    const valid = values.every(v => v !== null);
    const delta = valid ? original - values.reduce((a,b) => a + b, 0n) : null;
    balance.classList.toggle("pli-editor-unbalanced", delta !== 0n);
    balance.textContent = delta === null ? "请检查分录金额" : delta === 0n
      ? "合计 ¥" + yuan(original) + " · 与原金额一致"
      : (delta > 0n ? "还差 ¥" + yuan(delta) : "超出 ¥" + yuan(-delta));
  }
  function showDuplicate(message = "") {
    const same = entries.filter(e => String(message).replace(/,/g,"").includes(e.amount.value.replace(/,/g,"")));
    for (const entry of same.length ? same : entries) entry.showDuplicate();
  }
  if ((item["疑点"] || []).some(t => /重复|同日同额|已记过/.test(t) ||
    (direction === "收入" && /同额转账.*两笔转入/.test(t)))) showDuplicate();
  if (balance) balance.setAttribute("aria-live", "polite");
  updateTotal();
  scope.addEventListener("input", e => {
    e.target.removeAttribute("aria-invalid");
    updateTotal();
    onChange();
  });
  return {
    showDuplicate,
    read() {
      const rows = entries.map(e => e.read());
      if (rows.reduce((sum, line) => sum + cents(line["金额"]), 0n) !== original)
        invalid(entries[0].amount, "分录合计需与原始金额一致");
      return rows;
    }
  };
}

module.exports = {mountEditor, purposes, subcategories};
