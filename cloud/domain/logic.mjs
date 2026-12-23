import { CategoryTree, bookFields, bookFor, oldFun } from './categories.mjs';

// Pure validation and change planning. The caller applies all changes at one revision.
const company = '公司代报销';
const purposes = [company, '个人日常支出', '家庭共同开支', oldFun];
const groups = ['个人资产', '负债', '家庭共同', '往来款', '借款来源', '待分类'];
const transfers = ['转账', '还款'];
const credits = ['退款', '报销回款'];
const unknown = new Set([
  '', '—', '-', '/', '?', '？', '未知', '不详', '未说明', '未说明账户', '待定', '待确认', '待核实',
  '待补充', '待补充账户', '待核对', '微信', '微信支付', '支付宝', '支付宝支付', '银联', '云闪付',
]);

function check(ok, message) {
  if (!ok) throw new Error(message);
}
function record(x, fields) {
  check(x && typeof x === 'object' && !Array.isArray(x) &&
    (!fields || Object.keys(x).every(k => fields.includes(k))), '请检查提交的字段和格式。');
}
function text(s, limit, multiline = false) {
  check(typeof s === 'string' && s.length <= limit, '请检查文字格式和长度。');
  const v = s.replace(/\r\n/g, '\n').trim();
  check(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\ud800-\udfff<>]|(?:javascript|data|obsidian)\s*:|!\[|\[\[|\]\(/iu.test(v)
    && (multiline || !/[\n|]/.test(v)), '请使用纯文本，移除链接、嵌入或控制字符。');
  check(!/\d(?:[ -]?\d){10,}/.test(v.normalize('NFKC')), '请勿填写完整卡号、单号或手机号。');
  return v;
}
function day(value, today) {
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '0001-01-01' && value <= today && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value, '请检查日期，不能晚于今天。');
  return value;
}
function cents(value) {
  check(typeof value === 'string' && value.length <= 32 &&
    /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value.trim()), '请填写正数金额，精确到分。');
  const [units, fraction = ''] = value.trim().replaceAll(',', '').split('.');
  const amount = Number(units + fraction.padEnd(2, '0'));
  check(Number.isSafeInteger(amount) && amount > 0, '请检查金额，不能为零或超出记账范围。');
  return amount;
}
function canonical(name) {
  return name.trim().replace(/[（(](\d{4})[）)]$/, '($1)');
}
function account(name) {
  const normalized = canonical(text(name, 150));
  check(!unknown.has(normalized), '请填写实际资金账户，银行卡只写银行名称和尾号。');
  return normalized;
}
function companyName(name) {
  check(typeof name === 'string' && name.trim(), '请填写报销公司。');
  const value = text(name, 80);
  const label = value.normalize('NFKC').replace(/\s+/gu, '');
  check(!/\p{Cf}/u.test(value) && /[\p{L}\p{N}]/u.test(label) &&
    !/^(?:全部|所有|无|未指定|未分配|不详|未知|不确定|未说明|未填写|待定|待分配|待确认|待核实|待补充|待核对|待查)(?:报销)?(?:公司)?$/.test(label) &&
    !['公司待确认', '报销公司待确认', '公司代报销', '报销公司', '公司'].includes(label),
    '请填写实际报销公司名称。');
  return value;
}
function spendingPurpose(book, purpose) {
  if (book === undefined || book === '') return purpose;
  const fields = bookFields(book);
  check(purpose === '' || bookFor(purpose) === book, '账本与支出用途不一致。');
  return purpose || fields.purpose;
}

function change(kind, key, value) {
  return { kind, key, value };
}

function holder(pref) {
  if (pref?.ownerType === '本人') return '本人';
  return pref?.ownerType === '他人' ? pref.owner : '';
}

// Principal is derived from posted repayments across every period. No running
// balance on the loan row can drift or be confused with company reimbursements.
function principalBalances(data) {
  const balances = new Map();
  for (const r of data.ledger) {
    if (r.transferMode === '借款') balances.set(r.id, r.amount);
  }
  for (const r of data.ledger) {
    if (r.transferMode === '还款' && balances.has(r.loanId)) {
      balances.set(r.loanId, balances.get(r.loanId) - r.amount);
    }
  }
  return balances;
}

function movement(data, entry, row, tree) {
  const prefs = data.accountPrefs || [];
  const from = prefs.find(a => a.name === row.account);
  const to = prefs.find(a => a.name === row.toAccount);
  const fromOwner = holder(from), toOwner = holder(to);
  const differentBooks = from?.book && to?.book && from.book !== to.book;
  const differentOwners = fromOwner && toOwner && fromOwner !== toOwner;
  if (!('转账性质' in entry)) {
    check(!differentBooks && !differentOwners, '跨账本或不同持有人的转账，请先选择转账性质。');
    return { row };
  }
  const mode = entry['转账性质'];
  check(['收支', '借款', '还款', '内部转账'].includes(mode), '请选择转账性质。');
  check(row.kind === (mode === '还款' ? '还款' : '转账'), '交易类型和转账性质不一致。');
  check(from?.book && to?.book && fromOwner && toOwner, '请先在账户管理中设置双方账户的持有人和所属账本。');
  // Snapshot both ends from the server's current revision, never from the form.
  Object.assign(row, {
    transferMode: mode, fromBook: from.book, toBook: to.book, fromOwner, toOwner,
  });
  if (mode === '借款') {
    check(differentBooks || differentOwners, '同一账本、同一持有人之间请选择内部转账。');
  } else if (mode === '还款') {
    const loan = data.ledger.find(r => r.id === entry['借款原单'] && r.transferMode === '借款');
    check(loan, '请选择借款原单。');
    check(loan.toAccount === row.account && loan.account === row.toAccount &&
      loan.toOwner === fromOwner && loan.fromOwner === toOwner &&
      loan.toBook === from.book && loan.fromBook === to.book, '请使用原借款的收款账户向出借账户还款。');
    check(row.date > loan.date || (row.date === loan.date && (!loan.time || !row.time || row.time >= loan.time)),
      '还款不能早于借款。');
    check(row.amount <= principalBalances(data).get(loan.id), '本次还款不能超过尚未归还的本金。');
    row.loanId = loan.id;
  } else if (mode === '收支') {
    check(differentBooks, '按收支入账需要两个不同的账本。');
    // Exactly two linked postings replace the movement. Neither is also a
    // transfer, so the account statement never credits the destination twice.
    const { account, toAccount, ...common } = row;
    const side = (kind, own, peerAccount, fields) => {
      const categoryId = entry[kind + '分类编号'];
      const [category, sub = ''] = tree.path(categoryId, kind);
      return {
        ...common, kind, account: own, peerAccount, ...fields,
        categoryId, category, sub, net: row.amount,
      };
    };
    return { row, sides: [
      side('支出', account, toAccount, bookFields(from.book)),
      side('收入', toAccount, account, { book: to.book }),
    ] };
  }
  return { row };
}

// Match accounting.possible_duplicates even if the earlier entry came from another source.
function similar(row, other) {
  if (row.amount !== other.amount) return false;
  const gap = Math.abs(Date.parse(row.date) - Date.parse(other.date));
  if (gap > 86400000) return false;
  if (transfers.includes(row.kind)) {
    if (transfers.includes(other.kind)) return row.account === other.account && row.toAccount === other.toAccount;
    if (other.transferMode === '收支') {
      return other.kind === '支出'
        ? row.account === other.account && row.toAccount === other.peerAccount
        : row.account === other.peerAccount && row.toAccount === other.account;
    }
    return !!row.transferMode && ((other.kind === '支出' && other.account === row.account) ||
      (other.kind === '收入' && other.account === row.toAccount));
  }
  if (row.kind !== other.kind) return false;
  if (other.transferMode === '收支' && row.account === other.account) return true;
  if (credits.includes(row.kind)) return row.original === other.original;
  return (other.memo && (row.memo.includes(other.memo) || other.memo.includes(row.memo))) ||
    (row.party && row.party === other.party) ||
    (!gap && ((row.time && row.time === other.time) || row.category === other.category));
}

function prepareEntry(data, entry, today, tree) {
  record(entry);
  const kind = entry['类型'];
  const move = transfers.includes(kind), credit = credits.includes(kind), spend = kind === '支出';
  check(move || credit || spend || kind === '收入', '请选择有效的交易类型。');
  const fields = ['类型', '日期', '时间', '金额', '备注', '商户'];
  if (move) {
    fields.push('转出账户', '转入账户', '转账性质');
    if (entry['转账性质'] === '收支') fields.push('支出分类编号', '收入分类编号');
    if (entry['转账性质'] === '还款') fields.push('借款原单');
  } else fields.push('账户');
  if (credit) fields.push('原单');
  const purpose = spendingPurpose(entry['账本'], text(entry['支出用途'] ?? '', 30));
  if (spend) fields.push('支出用途', '账本');
  if (spend && purpose === company) fields.push('报销公司');
  if (spend || kind === '收入') fields.push('分类编号', '一级分类', '二级分类', '项目');
  record(entry, fields);
  const date = day(entry['日期'], today);
  const time = text(entry['时间'] ?? '', 5);
  check(!time || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), '时间应为 HH:mm。');
  const amount = cents(entry['金额']);
  const memo = text(entry['备注'], 300);
  check(memo && memo !== '—', '请填写事项说明。');
  const from = account(entry[move ? '转出账户' : '账户']);
  const to = move ? account(entry['转入账户']) : '';
  check(from !== to, '转入、转出账户不能相同。');
  check(!spend || purposes.includes(purpose), '请选择支出用途。');
  let category = text(entry['一级分类'] ?? '', 150);
  let sub = text(entry['二级分类'] ?? '', 150);
  let categoryId;
  if ('分类编号' in entry) {
    check(!category && !sub, '使用分类编号时无需另填一、二级分类。');
    categoryId = entry['分类编号'];
    [category, sub = ''] = tree.path(categoryId, kind);
  } else if (spend || kind === '收入') {
    check(category && category !== '—', '请选择收支分类。');
    categoryId = tree.legacy(kind, category, sub);
  }
  const row = {
    date, time, kind, amount, memo, account: from, toAccount: to, purpose, category,
    sub, project: text(entry['项目'] ?? '', 150),
    party: text(entry['商户'] ?? '', 150), source: '手动记账', original: '',
    net: move || credit ? 0 : amount, outstanding: purpose === company ? amount : 0,
  };
  if (categoryId) row.categoryId = categoryId;
  if (entry['账本']) row.book = entry['账本'];
  if (purpose === company) row.company = companyName(entry['报销公司']);
  if (move) return movement(data, entry, row, tree);
  if (!credit) return { row };

  const original = data.ledger.find(r => r.id === entry['原单']);
  check(original && original.kind === '支出', '请关联原支出。');
  check(original.transferMode !== '收支', '跨账本收支不能单独退款。');
  check(date >= original.date, '退款或回款日期不能早于原支出。');
  const advance = original.purpose === company;
  check(kind !== '报销回款' || advance, '报销回款只能关联公司代报销支出。');
  // The original's net and outstanding are maintained together. Credits are separate movements.
  const remaining = advance ? original.outstanding : original.net;
  check(Number.isSafeInteger(original.net) && Number.isSafeInteger(remaining) &&
    original.amount >= original.net && original.net >= remaining && amount <= remaining,
    '累计退款和报销回款不能超过原支出。');
  row.original = original.id;
  row.purpose = original.purpose;
  if (bookFor(original.purpose)) Object.assign(row, bookFields(bookFor(original.purpose)));
  // Migrated advances may still be unassigned. A later assignment updates their credits too.
  if (advance) row.company = original.company || '';
  return {
    row,
    revised: {
      ...original,
      net: original.net - (kind === '退款' ? amount : 0),
      outstanding: advance ? remaining - amount : 0,
    },
  };
}

function manual(data, action, body, id, today) {
  const tree = new CategoryTree(data);
  const { row, revised, sides } = prepareEntry(data, body.entry, today, tree);
  const keep = new Map();
  if (row.purpose === oldFun && row.kind === '支出') {
    tree.keepBranch(row, keep);
    row.categoryId = tree.assignment(row);
    Object.assign(row, bookFields(bookFor(row.purpose)));
    [row.category, row.sub = ''] = tree.path(row.categoryId, '支出');
  }
  const match = data.ledger.find(other => {
    if (row.amount !== other.amount || row.kind !== other.kind || !row.category) return similar(row, other);
    return similar(row, { ...other, category: tree.rootName(other) });
  });
  if (action === 'preview') {
    const result = {};
    if (match) result.duplicate = { id: match.id, date: match.date, kind: match.kind, amount: match.amount };
    return { changes: [], result };
  }
  check(!match || body.confirmDuplicate === true, '可能重复，请先核实是否为另一笔交易。');
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id) && !data.ledger.some(r => r.id === id),
    '流水编号无效或已存在，请刷新。');
  const changes = [];
  if (sides) {
    const incomingId = id + '-in';
    check(!data.ledger.some(r => r.id === incomingId), '收入流水编号已存在，请刷新。');
    changes.push(change('ledger', id, { id, ...sides[0], transferId: id }),
      change('ledger', incomingId, { id: incomingId, ...sides[1], transferId: id }));
  } else {
    if (row.transferMode) row.transferId = id;
    changes.push(change('ledger', id, { id, ...row }));
  }
  if (revised) changes.push(change('ledger', revised.id, revised));
  for (const [key, value] of keep) changes.push(change('category', key, value));
  return { changes, result: {} };
}

function linkedNote(data, item) {
  if (item.scope !== 'test' || item.source !== '支付宝导入' || item.status !== '待审核') return;
  const n = data.review?.notes?.[item.id];
  if (n && n.stage !== '已排除' && ['batch', 'row', 'date', 'amount'].every(k => item[k] === n[k])) return n;
}

function review(data, body) {
  check(data.review && !data.review.warning, '核对单目前只读。');
  check(Array.isArray(body.changes) && body.changes.length > 0 && body.changes.length <= 1500, '请检查修改列表。');
  const tree = new CategoryTree(data);
  const allowed = new Map();
  for (const item of data.imports) {
    const note = linkedNote(data, item);
    if (note) allowed.set(item.id, { note, kind: item.kind });
  }
  const keep = new Map();
  // A reference can be a finished review. Assisted batches may only write
  // fresh initial assessments, even when the reference is included.
  const assisted = body.referenceId !== undefined;
  const reference = allowed.get(body.referenceId);
  if (assisted) check(reference, '参考账单已不可用，请刷新。');
  const changes = body.changes.map(item => {
    record(item, ['id', 'status', 'purpose', 'category', 'categoryId', 'note', 'company', 'book']);
    const { id, status } = item;
    const purpose = spendingPurpose(item.book, item.purpose === undefined ? '' : item.purpose);
    check(Number.isSafeInteger(id) && id > 0 && allowed.has(id), '审核编号不匹配、不可编辑或重复，请刷新。');
    const { note: before, kind } = allowed.get(id);
    if (assisted) check(kind === reference.kind && before.stage === '初判' && !before.held &&
      !before.edit && status !== '清除', '批量建议只能用于收支类型一致、尚未处理的初判账单。');
    allowed.delete(id);
    check(['已核对', '待查', '已标记', '清除'].includes(status), '请选择核对状态。');
    check(purpose === '' || purposes.includes(purpose), '请选择有效的支出用途。');
    const edit = status === '清除' ? null : {
      status, purpose, category: text(item.category ?? '', 80, true), note: text(item.note ?? '', 500, true),
    };
    if (edit && item.book) edit.book = item.book;
    if (edit && item.categoryId !== undefined && item.categoryId !== '') {
      check(!edit.category, '使用分类编号时无需另填分类文字。');
      const node = tree.get(item.categoryId, purpose ? '支出' : undefined);
      if (assisted && ['收入', '支出'].includes(kind)) check(node.kind === kind, '收入和支出分类不能混用。');
      edit.categoryId = item.categoryId;
    }
    if (edit && item.company !== undefined && item.company !== '') {
      check(purpose === company, '只有公司代报销可以填写报销公司。');
      edit.company = companyName(item.company);
    }
    // Replacing the only legacy opinion must not orphan a referenced node.
    if (before.edit?.purpose === oldFun) tree.keepBranch({ ...before.edit, kind: '支出' }, keep);
    if (edit?.purpose === oldFun) {
      const old = { ...edit, kind: '支出' };
      tree.keepBranch(old, keep);
      edit.categoryId = tree.assignment(old);
      Object.assign(edit, bookFields(bookFor(oldFun)));
    }
    return change('note', String(id), { ...before, edit });
  });
  for (const [key, value] of keep) changes.push(change('category', key, value));
  return { changes, result: {} };
}

function assignCompany(data, body) {
  record(body, ['revision', 'ids', 'company']);
  const { ids } = body;
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= 1500, '请选择 1 至 1500 笔垫付原单。');
  const selected = new Set(ids);
  check(selected.size === ids.length, '请勿重复选择垫付原单。');
  const name = body.company === '' ? '' : companyName(body.company);
  const originals = data.ledger.filter(r => selected.has(r.id));
  check(originals.length === ids.length && originals.every(r => r.kind === '支出' && r.purpose === company),
    '请只选择公司代报销的垫付原单。');
  const linked = data.ledger.filter(r => credits.includes(r.kind) && selected.has(r.original));
  const changes = [...originals, ...linked].map(r => change('ledger', r.id, { ...r, company: name }));
  return { changes, result: {} };
}

function editAccount(data, body, today) {
  record(body, ['revision', 'name', 'alias', 'group', 'base', 'ownerType', 'owner', 'book']);
  const name = account(body.name);
  const alias = text(body.alias ?? '', 64);
  const group = body.group;
  check(groups.includes(group), '请选择账户分组。');
  // Same source evidence as the account page. Never convert another person's bank card into assets.
  let external = '';
  for (const item of data.imports || []) {
    if (!item.account || canonical(item.account) !== name || !/银行.+卡/.test(name)) continue;
    const note = linkedNote(data, item);
    if (note?.stage === '已答') external = note.summary?.match(/^向(.{1,16}?)借入/)?.[1] || external;
  }
  check(!external || group === '借款来源', '借款来源不能计入个人资产，请保留原分组。');
  // Legacy clients only send name/alias/group/base. Do not erase metadata
  // previously set by an owner-aware client when they update the anchor.
  const old = data.accountPrefs?.find(a => a.name === name);
  const book = 'book' in body ? body.book : old?.book || '';
  if (book !== '') bookFields(book);
  const ownerType = 'ownerType' in body ? body.ownerType : external ? '他人' : old?.ownerType || '';
  check(['', '本人', '他人'].includes(ownerType), '请选择账户持有人类型。');
  const owner = text('owner' in body ? body.owner : ownerType === '他人' ? external || old?.owner || '' : '', 64);
  check(!external || (ownerType === '他人' && owner === external), '借款来源账户须保留已确认的持有人。');
  if (ownerType === '他人') {
    const label = owner.normalize('NFKC').replace(/\s+/gu, '');
    check(!unknown.has(label) && !['本人', '自己', '他人', '待查', '未指定'].includes(label) &&
      !/\p{Cf}/u.test(owner) && /[\p{L}\p{N}]/u.test(label), '请填写他人的姓名或称呼。');
  } else check(!owner, '仅他人账户可填写持有人姓名。');
  const pref = { name, alias, group, ownerType, owner, book };
  if (old && (holder(old) !== holder(pref) || old.book !== book)) {
    const balances = principalBalances(data);
    const open = data.ledger.some(r => r.transferMode === '借款' &&
      (r.account === name || r.toAccount === name) && balances.get(r.id) > 0);
    check(!open, '该账户有未结清的借款，暂不能变更持有人或所属账本。');
  }
  let base = null;
  if (body.base !== null) {
    record(body.base, ['date', 'amount']);
    const date = day(body.base.date, today);
    check(Number.isSafeInteger(body.base.amount), '请填写精确到分的日终余额。');
    base = { name, date, amount: body.base.amount };
  }
  return {
    changes: [change('pref', name, pref), change('base', name, base)],
    result: {},
  };
}

function categoryEdit(data, body, id) {
  const { op } = body;
  check(['create', 'rename', 'move', 'delete'].includes(op), '请选择分类操作。');
  const fields = ['revision', 'op', op === 'create' ? 'kind' : 'id'];
  const patch = { ...body };
  if (op === 'create' || op === 'rename') {
    fields.push('name');
    patch.name = text(body.name, 50);
    check(patch.name && !/\p{Cf}/u.test(patch.name), '请填写有效的分类名称。');
  }
  if (op === 'create' || op === 'move') {
    fields.push('parentId');
    if (op === 'create' && body.parentId === undefined) patch.parentId = '';
  }
  record(body, fields);
  return new CategoryTree(data).edit(data, patch, id);
}

export function plan(data, action, body, id, today) {
  record(body);
  switch (action) {
    case 'preview':
    case 'manual': return manual(data, action, body, id, today);
    case 'review': return review(data, body);
    case 'category': return categoryEdit(data, body, id);
    case 'classify':
      record(body, ['revision', 'ids', 'categoryId']);
      return new CategoryTree(data).classify(data, body);
    case 'book':
      record(body, ['revision', 'ids', 'book']);
      return new CategoryTree(data).assignBook(data, body);
    case 'company': return assignCompany(data, body);
    case 'account': return editAccount(data, body, today);
    default: throw new Error('不支持的账本操作。');
  }
}
