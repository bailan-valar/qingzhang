import { CategoryTree, bookFields, bookFor, oldFun } from './categories.mjs';
import { TagTree } from './tags.mjs';
import { buildClaims } from './claims.mjs';
import { toClaimStore } from './claim-store.mjs';

// Pure validation and change planning. The caller applies all changes at one revision.
const company = '公司代报销';
const purposes = [company, '个人日常支出', '家庭共同开支', oldFun];
const groups = ['个人资产', '负债', '家庭共同', '往来款', '借款来源', '待分类'];
const transfers = ['转账', '还款'];
const credits = ['退款', '报销回款'];
const minute = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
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
function spendingPurpose(book, purpose, books) {
  if (book === undefined || book === '') {
    const fallback = bookFor(purpose);
    if (fallback) bookFields(fallback, books);
    return purpose;
  }
  const fields = bookFields(book, books);
  check(purpose === '' || bookFor(purpose) === bookFor(fields.purpose), '账本与支出用途不一致。');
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
  const expense = bookFields(from.book, data.books);
  bookFields(to.book, data.books);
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
      side('支出', account, toAccount, expense),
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
  const purpose = spend ? spendingPurpose(entry['账本'], text(entry['支出用途'] ?? '', 30), data.books) : '';
  if (spend) fields.push('支出用途', '账本');
  if (kind === '收入') {
    fields.push('账本');
    if ('账本' in entry && entry['账本'] !== '') bookFields(entry['账本'], data.books);
  }
  if (spend && purpose === company) fields.push('报销公司');
  if (spend || kind === '收入') fields.push('分类编号', '一级分类', '二级分类', '项目');
  record(entry, fields);
  const date = day(entry['日期'], today);
  const time = text(entry['时间'] ?? '', 5);
  check(!time || minute.test(time), '时间应为 HH:mm。');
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
  // 承担方 is independent from the consumption category. New expenses persist
  // it explicitly; older rows are still interpreted from purpose/book until
  // their one-time backfill.
  if (spend) row.bearer = purpose === company ? '公司' : purpose === '家庭共同开支' ? '家庭' : '本人';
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
  const originalBook = bookFor(original.purpose);
  if (originalBook) Object.assign(row, bookFields(original.book || originalBook, data.books));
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

function manual(data, action, body, id, today, now = '23:59') {
  if ('importId' in body) {
    check(action === 'manual', '导入记录只能直接确认入账，不能使用普通手工记账预览。');
    return postImported(data, body, id, today, now);
  }
  const tree = new CategoryTree(data);
  const { row, revised, sides } = prepareEntry(data, body.entry, today, tree);
  const keep = new Map();
  if (row.purpose === oldFun && row.kind === '支出') {
    tree.keepBranch(row, keep);
    row.categoryId = tree.assignment(row);
    Object.assign(row, bookFields(row.book || bookFor(row.purpose), data.books));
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

const importDraftFields = ['type', 'purpose', 'book', 'categoryId', 'account', 'memo', 'party', 'project', 'company', 'originalId'];
const importDraftTypes = ['支出', '收入', '退款', '报销回款', 'ai往来'];
const triageStages = ['待整理', '待补充', '待确认', '挂起待查'];

function importLive(data, id) {
  check(Number.isSafeInteger(id) && id > 0, '请选择正式导入库的待审核记录。');
  const item = (data.imports || []).find(r => r.scope === 'live' && r.id === id);
  check(item, '未找到该正式导入记录，请刷新后重试。');
  return item;
}

function cleanImportDraft(value) {
  record(value, importDraftFields);
  const out = {};
  if (value.type !== undefined && value.type !== '') {
    check(importDraftTypes.includes(value.type), '请选择有效的入账类型。');
    out.type = value.type;
  }
  for (const [key, limit] of [['purpose', 30], ['book', 60], ['categoryId', 1024], ['account', 150],
    ['memo', 300], ['party', 150], ['project', 150], ['company', 80], ['originalId', 100]]) {
    if (value[key] === undefined) continue;
    check(typeof value[key] === 'string', '请检查整理草稿的格式。');
    const clean = text(value[key], limit);
    if (clean) out[key] = clean;
  }
  return out;
}

function importTriage(data, body, today, now) {
  const op = body.op;
  check(['save', 'exclude', 'duplicate', 'restore'].includes(op), '请选择整理操作。');
  const item = importLive(data, body.id);
  const stamp = `${today} ${now}`;
  if (op === 'save') {
    record(body, ['revision', 'op', 'id', 'stage', 'draft', 'note']);
    check(item.status === '待审核', '只有待审核的导入记录可以保存整理草稿。');
    const stage = body.stage ?? '待整理';
    check(triageStages.includes(stage), '请选择有效的整理进度。');
    const draft = cleanImportDraft(body.draft ?? {});
    const note = text(body.note ?? '', 500, true);
    const triage = { ...(item.triage || {}), stage, draft, note, updatedAt: stamp };
    return { changes: [change('import', `live-${item.id}`, { ...item, triage })], result: { state: stage } };
  }
  if (op === 'exclude') {
    record(body, ['revision', 'op', 'id', 'reason', 'note']);
    check(item.status === '待审核', '只有待审核的导入记录可以排除。');
    const reason = text(body.reason ?? '其他', 80);
    check(reason, '请填写排除原因。');
    const note = text(body.note ?? '', 500, true);
    return {
      changes: [change('import', `live-${item.id}`, {
        ...item, status: '已排除', resolution: { kind: 'excluded', reason, note, at: stamp },
      })],
      result: { state: '已排除' },
    };
  }
  if (op === 'duplicate') {
    record(body, ['revision', 'op', 'id', 'primaryKind', 'primaryId', 'note']);
    check(item.status === '待审核', '只有待审核的导入记录可以标为重复佐证。');
    const primaryKind = body.primaryKind;
    check(['import', 'ledger'].includes(primaryKind), '请选择要关联的主记录。');
    let primary;
    if (primaryKind === 'import') {
      check(Number.isSafeInteger(body.primaryId) && body.primaryId !== item.id, '请选择另一条待审核记录。');
      primary = (data.imports || []).find(r => r.scope === 'live' && r.id === body.primaryId);
      check(primary && ['待审核', '已入账'].includes(primary.status),
        '主记录必须是另一条待审核或已入账的正式导入记录。');
    } else {
      check(typeof body.primaryId === 'string' && body.primaryId, '请选择一条已入账流水。');
      primary = (data.ledger || []).find(r => r.id === body.primaryId);
      check(primary, '所选的已入账主记录不存在，请刷新。');
    }
    check(primary.amount === item.amount, '只能把金额相同的记录标为重复佐证。');
    const note = text(body.note ?? '', 500, true);
    const resolution = {
      kind: 'duplicate', primary: { kind: primaryKind, id: primary.id }, note, at: stamp,
    };
    const duplicateOf = { kind: primaryKind, id: primary.id };
    return {
      changes: [change('import', `live-${item.id}`, { ...item, status: '重复佐证', duplicateOf, resolution })],
      result: { state: '重复佐证' },
    };
  }
  record(body, ['revision', 'op', 'id']);
  check(['已排除', '重复佐证'].includes(item.status), '只有已排除或重复佐证的记录可以恢复为待审核。');
  const { resolution, duplicateOf, posted, ...rest } = item;
  return { changes: [change('import', `live-${item.id}`, { ...rest, status: '待审核' })], result: { state: '待审核' } };
}

function postImported(data, body, id, today, now = '23:59') {
  record(body, ['revision', 'importId', 'entry', 'confirmDuplicate']);
  const item = importLive(data, body.importId);
  check(item.status === '待审核', '该记录不是待审核状态，请刷新后重试。');
  const tree = new CategoryTree(data);
  const { row, revised } = prepareEntry(data, body.entry, today, tree);
  if (transfers.includes(row.kind)) {
    check(row.kind === '转账' && row.transferMode === '内部转账' && row.toAccount === 'ai账户' && row.account !== 'ai账户',
      '导入记录确认入账支持支出、收入、退款、报销回款，以及冲减 ai账户往来；其他转账、还款请在账户转账中登记。');
  }
  const keep = new Map();
  if (row.purpose === oldFun && row.kind === '支出') {
    tree.keepBranch(row, keep);
    row.categoryId = tree.assignment(row);
    Object.assign(row, bookFields(row.book || bookFor(row.purpose), data.books));
    [row.category, row.sub = ''] = tree.path(row.categoryId, '支出');
  }
  const match = data.ledger.find(other => {
    if (row.amount !== other.amount || row.kind !== other.kind || !row.category) return similar(row, other);
    return similar(row, { ...other, category: tree.rootName(other) });
  });
  check(!match || body.confirmDuplicate === true,
    `可能与已入账流水 ${match?.id || ''} 重复。请核对原单；确属重复请标为重复佐证，确为另一笔请勾选确认后再入账。`);
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id) && !data.ledger.some(r => r.id === id),
    '流水编号无效或已存在，请刷新。');
  row.source = item.source;
  row.importId = item.id;
  row.importBatch = item.batch;
  const changes = [change('ledger', id, { id, ...row })];
  if (revised) changes.push(change('ledger', revised.id, revised));
  for (const [key, value] of keep) changes.push(change('category', key, value));
  const stamp = `${today} ${now}`;
  changes.push(change('import', `live-${item.id}`, {
    ...item, status: '已入账', posted: [id], triage: { ...(item.triage || {}), stage: '已入账', updatedAt: stamp },
  }));
  for (const other of data.imports || []) {
    if (other.scope === 'live' && other.status === '重复佐证' && other.duplicateOf?.kind === 'import'
        && other.duplicateOf.id === item.id) {
      changes.push(change('import', `live-${other.id}`, { ...other, posted: [id] }));
    }
  }
  return { changes, result: { ledgerId: id } };
}

function linkedNote(data, item) {
  if (item.scope !== 'test' || item.source !== '支付宝导入' || item.status !== '待审核') return;
  const n = data.review?.notes?.[item.id];
  if (n && n.stage !== '已排除' && ['batch', 'row', 'date', 'amount'].every(k => item[k] === n[k])) return n;
}

function review(data, body, today, now = '23:59') {
  if (body.op === 'promote_test') return promoteTest(data, body, today, now);
  if (!Array.isArray(body.changes)) return importTriage(data, body, today, now);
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
    check(Number.isSafeInteger(id) && id > 0 && allowed.has(id), '审核编号不匹配、不可编辑或重复，请刷新。');
    const { note: before, kind } = allowed.get(id);
    if (assisted) check(kind === reference.kind && before.stage === '初判' && !before.held &&
      !before.edit && status !== '清除', '批量建议只能用于收支类型一致、尚未处理的初判账单。');
    allowed.delete(id);
    check(['已核对', '待查', '已标记', '清除'].includes(status), '请选择核对状态。');
    const income = kind === '收入';
    if (income) {
      check(item.purpose === undefined || item.purpose === '', '收入不能选择支出用途。');
      if (item.book) bookFields(item.book, data.books);
    }
    const purpose = income ? '' : spendingPurpose(item.book, item.purpose === undefined ? '' : item.purpose, data.books);
    check(purpose === '' || purposes.includes(purpose), '请选择有效的支出用途。');
    const edit = status === '清除' ? null : {
      status, purpose, category: text(item.category ?? '', 80, true), note: text(item.note ?? '', 500, true),
    };
    if (edit && item.book) edit.book = item.book;
    if (edit && item.categoryId !== undefined && item.categoryId !== '') {
      check(!edit.category, '使用分类编号时无需另填分类文字。');
      const directed = ['收入', '支出'].includes(kind);
      const node = tree.get(item.categoryId, directed ? undefined : purpose ? '支出' : undefined);
      // A legacy override may stay visible and unchanged, but new edits must match direction.
      if (directed && node.kind !== kind && before.edit?.categoryId !== item.categoryId)
        check(false, '收入和支出分类不能混用。');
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
      Object.assign(edit, bookFields(edit.book || bookFor(oldFun), data.books));
    }
    return change('note', String(id), { ...before, edit });
  });
  for (const [key, value] of keep) changes.push(change('category', key, value));
  return { changes, result: {} };
}

// One-time consolidation of the legacy test import scope into the official
// import library. Rows already represented in live are merged (not duplicated);
// their old notes are carried as read-only legacyReviews. The rest get a fresh
// id in the 10000+ band so they can never collide with live ids 1..1287.
function promoteTest(data, body, today, now = '23:59') {
  record(body, ['revision', 'op']);
  const test = (data.imports || []).filter(r => r.scope === 'test');
  check(test.length > 0, '当前没有测试导入库记录可迁移。');
  const live = (data.imports || []).filter(r => r.scope === 'live');
  const liveIds = new Set(live.map(r => r.id));
  for (const r of test) check(!liveIds.has(10000 + r.id), '迁移编号与正式导入库冲突，已停止。');

  const matchKey = r => JSON.stringify([
    r.source, r.date, r.time || '', r.amount, String(r.party || '').trim(), r.kind,
  ]);
  const byKey = new Map();
  for (const r of live) {
    const key = matchKey(r);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  const notes = data.review?.notes || {};
  const stamp = `${today} ${now}`;
  const legacyRows = [];
  const chosen = new Map();
  for (const r of [...test].sort((a, b) => a.id - b.id)) {
    const pool = byKey.get(matchKey(r)) || [];
    const posted = pool.filter(x => x.status === '已入账');
    const pending = pool.filter(x => x.status === '待审核');
    let target = null;
    if (posted.length === 1) target = posted[0];
    else if (posted.length === 0 && pending.length === 1) target = pending[0];
    else if (pool.length === 1) target = pool[0];
    check(!pool.length || target, `测试记录 ${r.id} 对应多条正式记录，无法安全合并，已停止。`);
    if (target) {
      check(!chosen.has(target.id), `多条测试记录同时对应正式记录 ${target.id}，无法安全合并，已停止。`);
      chosen.set(target.id, r);
    }
    legacyRows.push({r, target});
  }

  const legacyOf = note => {
    if (!note) return null;
    const out = {
      stage: note.stage || '', summary: note.summary || '', advice: note.advice || '',
      topic: note.topic || '', group: note.group || '', held: !!note.held,
    };
    if (note.edit) out.edit = note.edit;
    return out;
  };
  const noteText = n => [n?.summary, n?.advice].filter(Boolean).join('；').slice(0, 500);

  // Assign batch ids for the moved records. Existing live batches keep their
  // names; old ALI-0002..0022 are free and keep their original numbering.
  const oldBatches = new Map((data.batches || []).filter(b => b.scope === 'test').map(b => [b.id, b]));
  const usedBatchIds = new Set((data.batches || []).filter(b => b.scope === 'live').map(b => b.id));
  const prefixOf = new Map(importSources);
  const nextBatch = source => {
    const prefix = prefixOf.get(source) || 'MIG';
    let max = 0;
    for (const id of usedBatchIds) {
      const m = new RegExp('^' + prefix + '-(\\d+)$').exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    let id;
    do { id = `${prefix}-${String(++max).padStart(4, '0')}`; } while (usedBatchIds.has(id));
    usedBatchIds.add(id);
    return id;
  };
  const batchMap = new Map();
  for (const {r, target} of legacyRows) {
    if (target) continue;
    if (!batchMap.has(r.batch)) {
      const old = oldBatches.get(r.batch);
      const candidate = r.batch && !usedBatchIds.has(r.batch) ? r.batch : nextBatch(r.source);
      if (!usedBatchIds.has(candidate) && candidate !== r.batch) usedBatchIds.add(candidate);
      else if (candidate === r.batch) usedBatchIds.add(candidate);
      batchMap.set(r.batch, {
        id: candidate,
        source: r.source,
        date: old?.date || stamp,
        ids: [],
        migratedFrom: 'test',
      });
    }
  }

  const changes = [];
  const newIds = [];
  const mergedIds = [];
  const byExisting = new Map();
  for (const {r, target} of legacyRows) {
    const note = legacyOf(notes[String(r.id)]);
    const legacyReviews = note ? [{testId: r.id, batch: r.batch, row: r.row, ...note}] : [];
    if (target) {
      mergedIds.push(target.id);
      let upd = byExisting.get(target.id);
      if (!upd) upd = {...target, legacyReviews: [...(target.legacyReviews || [])], migratedFromTests: [...(target.migratedFromTests || [])]};
      upd.legacyReviews.push(...legacyReviews);
      upd.migratedFromTests.push({id: r.id, batch: r.batch, row: r.row});
      if (note && upd.status === '待审核') {
        upd.triage = {
          ...(upd.triage || {}),
          stage: upd.triage?.stage || '待整理',
          draft: upd.triage?.draft || {},
          note: upd.triage?.note || noteText(note),
          updatedAt: upd.triage?.updatedAt || stamp,
        };
      }
      byExisting.set(target.id, upd);
    } else {
      const newId = 10000 + r.id;
      newIds.push(newId);
      const bucket = batchMap.get(r.batch);
      bucket.ids.push(newId);
      const row = {
        ...r, id: newId, scope: 'live', batch: bucket.id, posted: [],
        links: [...(r.links || [])],
        migratedFrom: {scope: 'test', id: r.id, batch: r.batch, row: r.row},
      };
      if (legacyReviews.length) row.legacyReviews = legacyReviews;
      if (r.status === '已排除') {
        row.status = '已排除';
        row.resolution = {
          kind: 'excluded', reason: '测试区已排除（迁移保留）',
          note: noteText(note), at: stamp,
        };
      } else row.status = '待审核';
      changes.push(change('import', `live-${newId}`, row));
    }
  }
  for (const r of test) changes.push(change('import', `test-${r.id}`, null));
  for (const upd of byExisting.values()) changes.push(change('import', `live-${upd.id}`, upd));
  for (const old of oldBatches.values()) changes.push(change('batch', `test-${old.id}`, null));
  for (const bucket of batchMap.values()) {
    changes.push(change('batch', `live-${bucket.id}`, {
      ...bucket, added: bucket.ids.length, total: bucket.ids.length, scope: 'live',
    }));
  }
  for (const id of Object.keys(notes)) changes.push(change('note', id, null));
  const batchCount = batchMap.size;
  return {
    changes,
    result: {
      migrated: newIds.length, merged: mergedIds.length, batches: batchCount,
      notes: Object.keys(notes).length, remainingTest: test.length - newIds.length - mergedIds.length,
    },
  };
}

const importSources = new Map([
  ['微信导入', 'WX'], ['支付宝导入', 'ALI'],
  ['农业银行导入', 'ABC'], ['农业银行信用卡导入', 'ABCC'],
  ['招商银行导入', 'CMB'], ['招商银行信用卡导入', 'CMBC'],
]);
const importTime = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
const importRuleResultFields = ['type', 'book', 'categoryId', 'account', 'memo', 'project', 'company', 'advice'];
const importRuleDraftFields = ['type', 'book', 'categoryId', 'account', 'memo', 'project', 'company'];
const importRuleDirections = ['', '支出', '收入', '不计收支'];

function importRuleText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function importRuleWords(value, label) {
  if (value === undefined) return [];
  check(Array.isArray(value) && value.length <= 30, `${label}最多 30 项。`);
  const out = [];
  for (const word of value) {
    check(typeof word === 'string', `请检查${label}的格式。`);
    const clean = text(word, 80);
    if (clean && !out.some(old => importRuleText(old) === importRuleText(clean))) out.push(clean);
  }
  return out;
}

// Rules only suggest values for the owner's live intake records. They never
// post a ledger row, and a rule hit is not evidence that the guess is true.
export function importRuleMatches(rule, row) {
  if (!rule.enabled) return false;
  if (rule.source && rule.source !== row.source) return false;
  if (rule.direction && rule.direction !== row.kind) return false;
  const party = importRuleText(row.party);
  const combined = party + ' ' + importRuleText(row.product);
  if (rule.partyMode === 'exact' && party !== importRuleText(rule.party)) return false;
  if (rule.partyMode === 'contains' && !party.includes(importRuleText(rule.party))) return false;
  if ((rule.keywords || []).length && !rule.keywords.some(word => combined.includes(importRuleText(word)))) return false;
  if ((rule.exclude || []).some(word => combined.includes(importRuleText(word)))) return false;
  return true;
}

function importRuleOrder(a, b) {
  const specific = Number(Boolean(b.source)) - Number(Boolean(a.source));
  if (specific) return specific;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return String(a.id).localeCompare(String(b.id));
}

// Source-specific rules win over global rules, then higher priorities win.
// A same-level disagreement leaves that field blank and reports a conflict.
export function importRuleSuggestions(rules, row) {
  const matched = (rules || []).filter(rule => importRuleMatches(rule, row)).sort(importRuleOrder);
  const draft = {}, conflicts = {};
  for (const field of importRuleDraftFields) {
    const candidates = matched.filter(rule => rule.apply !== 'hint' && rule.result?.[field]);
    if (!candidates.length) continue;
    const top = candidates[0];
    const tie = candidates.filter(rule => rule.source === top.source && rule.priority === top.priority);
    const values = [...new Set(tie.map(rule => rule.result[field]))];
    if (values.length > 1) {
      conflicts[field] = values.map(value => ({
        value, rules: tie.filter(rule => rule.result[field] === value).map(rule => rule.id),
      }));
    } else draft[field] = top.result[field];
  }
  return {matched: matched.map(rule => rule.id), draft, conflicts};
}

function cleanImportRule(data, value, existing, stamp) {
  record(value, ['name', 'enabled', 'source', 'priority', 'direction', 'partyMode', 'party',
    'keywords', 'exclude', 'apply', 'result']);
  const name = text(value.name ?? '', 60);
  check(name, '请填写规则名称。');
  const enabled = value.enabled === undefined ? true : value.enabled;
  check(typeof enabled === 'boolean', '请选择是否启用规则。');
  check(typeof value.source === 'string' && (value.source === '' || importSources.has(value.source)),
    '请选择有效的规则来源。');
  const priority = value.priority === undefined ? 100 : value.priority;
  check(Number.isSafeInteger(priority) && priority >= 0 && priority <= 9999,
    '优先级须为 0 至 9999 的整数。');
  check(importRuleDirections.includes(value.direction ?? ''), '请选择有效的原表收支方向。');
  const partyMode = value.partyMode ?? '';
  check(['', 'exact', 'contains'].includes(partyMode), '请选择交易对方的匹配方式。');
  const party = text(value.party ?? '', 150);
  check((partyMode === '') === (party === ''), '请填写交易对方，并选择等于或包含。');
  const keywords = importRuleWords(value.keywords, '关键词');
  const exclude = importRuleWords(value.exclude, '排除词');
  check(party || keywords.length, '请至少填写交易对方或关键词条件。');
  const apply = value.apply ?? 'fill';
  check(['fill', 'hint'].includes(apply), '请选择规则的提醒强度。');

  const raw = value.result;
  check(raw && typeof raw === 'object' && !Array.isArray(raw), '请设置规则结果。');
  record(raw, importRuleResultFields);
  const result = {};
  if (typeof raw.type === 'string' && raw.type !== '') {
    check(importDraftTypes.includes(raw.type), '请选择有效的入账类型。');
    result.type = raw.type;
  }
  for (const [key, limit] of [['book', 60], ['categoryId', 1024], ['account', 150],
    ['memo', 300], ['project', 150], ['company', 80], ['advice', 500]]) {
    if (raw[key] === undefined || raw[key] === '') continue;
    check(typeof raw[key] === 'string', '请检查规则结果的格式。');
    const clean = text(raw[key], limit);
    if (clean) result[key] = clean;
  }
  if (result.book) {
    check(result.type === '支出', '只有支出规则可以设置支出归属。');
    if (result.book !== company) bookFields(result.book, data.books);
  }
  if (result.categoryId) {
    check(result.type === '支出' || result.type === '收入', '请先选择支出或收入类型，再设置分类。');
    new CategoryTree(data).get(result.categoryId, result.type);
  }
  if (result.company) {
    check(result.type === '支出' && result.book === company, '只有公司代报销可以填写报销公司。');
    result.company = companyName(result.company);
  }
  check(Object.keys(result).length > 0, '请至少设置一项规则结果或提示。');

  return {
    name, enabled, source: value.source, priority, direction: value.direction ?? '',
    partyMode, party, keywords, exclude, apply, result,
    createdAt: existing?.createdAt || stamp, updatedAt: stamp,
  };
}

function ruleEdit(data, body, id, today, now) {
  const op = body.op;
  check(['create', 'update', 'toggle', 'delete'].includes(op), '请选择导入规则操作。');
  const rules = data.importRules || [];
  const stamp = `${today} ${now}`;
  if (op === 'create') {
    record(body, ['revision', 'op', 'rule']);
    check(/^[A-Za-z0-9_-]{1,100}$/.test(id) && !rules.some(rule => rule.id === id),
      '规则编号无效或已存在，请刷新。');
    const rule = cleanImportRule(data, body.rule, null, stamp);
    return {changes: [change('rule', id, {id, ...rule})], result: {id}};
  }
  if (op === 'update') {
    record(body, ['revision', 'op', 'id', 'rule']);
    const old = rules.find(rule => rule.id === body.id);
    check(old, '未找到该导入规则，请刷新后重试。');
    const rule = cleanImportRule(data, body.rule, old, stamp);
    return {changes: [change('rule', old.id, {id: old.id, ...rule})], result: {id: old.id}};
  }
  record(body, ['revision', 'op', 'id']);
  const old = rules.find(rule => rule.id === body.id);
  check(old, '未找到该导入规则，请刷新后重试。');
  if (op === 'delete') return {changes: [change('rule', old.id, null)], result: {}};
  const next = {...old, enabled: !old.enabled, updatedAt: stamp};
  return {changes: [change('rule', old.id, next)], result: {enabled: next.enabled}};
}

// Import rows are untrusted text until they are stored as pending review records.
// Keep punctuation that can appear in a merchant description, but reject markup,
// control characters and unmasked references before they reach the snapshot.
function importPlain(value, limit, label) {
  check(typeof value === 'string' && value.length <= limit * 4, `请检查${label}的格式和长度。`);
  const v = value.replace(/\s+/gu, ' ').trim();
  check(v.length <= limit, `${label}过长。`);
  check(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f<>]|(?:javascript|data)\s*:|!\[|\[\[|\]\(/iu.test(v),
    `请使用纯文本${label}。`);
  check(!/\d(?:[ -]?\d){10,}/.test(v.normalize('NFKC')), `${label}含完整单号或手机号，请先遮掩。`);
  return v;
}

function importPartyKey(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function importPartySimilar(a, b) {
  const x = importPartyKey(a), y = importPartyKey(b);
  if (Math.min(x.length, y.length) < 2) return false;
  return x.includes(y) || y.includes(x);
}

// Only suggestions for human review. No imported row is posted to the ledger.
function importWarnings(data, item, scope, source) {
  if (!['支出', '收入'].includes(item.kind) || item.amount <= 0) return [];
  const at = Date.parse(item.date + 'T00:00:00Z');
  const same = [], near = [];
  for (const other of data.ledger || []) {
    if (other.kind !== item.kind || other.amount !== item.amount) continue;
    const gap = Math.abs(at - Date.parse(other.date + 'T00:00:00Z'));
    if (gap === 0) same.push(other.id);
    else if (gap === 86400000 && importPartySimilar(item.party, other.party || other.memo || '')) {
      near.push(other.id);
    }
  }
  const otherPending = [];
  for (const other of data.imports || []) {
    if (other.scope !== scope || other.status !== '待审核' || other.source === source) continue;
    if (other.kind === item.kind && other.amount === item.amount && other.date === item.date) {
      otherPending.push(other.id);
    }
  }
  const list = ids => {
    const shown = ids.slice(0, 6).join('、');
    return ids.length > 6 ? `${shown} 等 ${ids.length} 笔` : shown;
  };
  const issues = [];
  if (same.length) issues.push(`与已入账流水 ${list(same)} 同日同额，核对是否已记过。`);
  if (near.length) issues.push(`与已入账流水 ${list(near)} 日期相差一天、金额相同且对方相似，核对是否同一笔。`);
  if (otherPending.length) issues.push(
    `与待审核的其他来源记录 ${list(otherPending)} 同日同额，核对是否同一笔在不同渠道重复导入。`);
  return issues;
}

function importRows(data, body, today, now) {
  record(body, ['revision', 'source', 'scope', 'rows']);
  const source = body.source;
  const prefix = importSources.get(source);
  check(prefix, '导入来源不在当前支持的范围内。');
  const scope = body.scope ?? 'live';
  check(scope === 'live' || scope === 'test', '导入范围须为 live 或 test。');
  check(Array.isArray(body.rows) && body.rows.length > 0 && body.rows.length <= 2000,
    '请提交 1 至 2000 笔待审核账单明细。');

  const existing = (data.imports || []).filter(r => r.scope === scope);
  const byHash = new Map();
  let maxId = 0;
  for (const r of existing) {
    if (Number.isSafeInteger(r.id) && r.id > maxId) maxId = r.id;
    if (typeof r.tradeHash === 'string' && /^[0-9a-f]{64}$/.test(r.tradeHash)) byHash.set(r.tradeHash, r);
  }
  let seq = 0;
  for (const b of data.batches || []) {
    if (b.scope !== scope || b.source !== source || typeof b.id !== 'string') continue;
    const match = new RegExp('^' + prefix + '-(\\d+)$').exec(b.id);
    if (match) seq = Math.max(seq, Number(match[1]));
  }
  const batchId = `${prefix}-${String(seq + 1).padStart(4, '0')}`;
  check(!(data.batches || []).some(b => b.scope === scope && b.id === batchId), '导入批次编号冲突，请刷新。');

  const fields = ['row', 'date', 'time', 'kind', 'amount', 'party', 'product', 'state',
    'account', 'suggestion', 'issues', 'tradeHash'];
  const seenRows = new Set();
  let nextId = maxId + 1, added = 0;
  const ids = [], changes = [];
  for (const item of body.rows) {
    record(item, fields);
    check(Number.isSafeInteger(item.row) && item.row > 0 && item.row <= 1000000 && !seenRows.has(item.row),
      '导入明细的原表行号无效或重复。');
    seenRows.add(item.row);
    const date = day(item.date, today);
    check(typeof item.time === 'string' && (item.time === '' || importTime.test(item.time)),
      '请检查导入明细的交易时间。');
    const time = item.time;
    check(['支出', '收入', '不计收支'].includes(item.kind), '请检查导入明细的收支方向。');
    check(Number.isSafeInteger(item.amount) && item.amount >= 0 && item.amount <= 99999999999,
      '请检查导入明细的金额。');
    check(typeof item.tradeHash === 'string' && /^[0-9a-f]{64}$/.test(item.tradeHash),
      '请检查导入明细的交易指纹。');
    check(Array.isArray(item.issues) && item.issues.length <= 30, '导入疑点最多 30 项。');
    const party = importPlain(item.party, 150, '交易对方');
    const product = importPlain(item.product, 300, '商品说明');
    const state = importPlain(item.state, 80, '交易状态');
    const account = importPlain(item.account, 150, '账户');
    const suggestion = importPlain(item.suggestion, 500, '分类建议');
    const issues = [];
    for (const issue of item.issues) {
      const value = importPlain(issue, 500, '疑点');
      if (value) issues.push(value);
    }

    const duplicate = byHash.get(item.tradeHash);
    if (duplicate) {
      check(duplicate.date === date && duplicate.time === time && duplicate.kind === item.kind &&
        duplicate.amount === item.amount,
        `第 ${item.row} 行交易单号与已有记录相同但交易内容不符，请核对。`);
      ids.push(duplicate.id);
      continue;
    }

    const id = nextId++;
    const row = {
      id, row: item.row, date, kind: item.kind, time, batch: batchId, links: [],
      party, scope, state, amount: item.amount, issues: [...issues, ...importWarnings(data, {
        kind: item.kind, amount: item.amount, date, party,
      }, scope, source)],
      posted: [], source, status: '待审核', account, product, suggestion, tradeHash: item.tradeHash,
    };
    check(!(data.imports || []).some(r => r.scope === scope && r.id === id), '导入编号冲突，请刷新。');
    byHash.set(item.tradeHash, row);
    ids.push(id);
    added++;
    changes.push(change('import', `${scope}-${id}`, row));
  }
  const total = body.rows.length;
  const batch = { id: batchId, date: `${today} ${now}`, added, scope, total, source, ids };
  changes.unshift(change('batch', `${scope}-${batchId}`, batch));
  return { changes, result: { batch: batchId, ids, added, total, duplicates: total - added } };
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

function editAccount(data, body, today, now) {
  record(body, ['revision', 'name', 'alias', 'group', 'base', 'ownerType', 'owner', 'book', 'partyKind', 'status']);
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
  if (book !== '') bookFields(book, data.books);
  const ownerType = 'ownerType' in body ? body.ownerType : external ? '他人' : old?.ownerType || '';
  check(['', '本人', '他人'].includes(ownerType), '请选择账户持有人类型。');
  const owner = text('owner' in body ? body.owner : ownerType === '他人' ? external || old?.owner || '' : '', 64);
  check(!external || (ownerType === '他人' && owner === external), '借款来源账户须保留已确认的持有人。');
  if (ownerType === '他人') {
    const label = owner.normalize('NFKC').replace(/\s+/gu, '');
    check(!unknown.has(label) && !['本人', '自己', '他人', '待查', '未指定'].includes(label) &&
      !/\p{Cf}/u.test(owner) && /[\p{L}\p{N}]/u.test(label), '请填写他人的姓名或称呼。');
  } else check(!owner, '仅他人账户可填写持有人姓名。');
  // Two orthogonal pieces of the unified 往来 model: who/what the counterparty is,
  // and whether this (usually legacy 往来款) account has been settled and hidden.
  // Older clients that omit them keep their previous values; new accounts default
  // to an unspecified party kind and an active account.
  const partyKind = 'partyKind' in body ? body.partyKind : old?.partyKind || '';
  check(['', '个人', '组织'].includes(partyKind), '请选择往来对象类型：个人或组织。');
  const status = 'status' in body ? body.status : old?.status || 'active';
  check(['active', 'settled'].includes(status), '账户状态无效。');
  const pref = { name, alias, group, ownerType, owner, book, partyKind, status };
  if (old && (holder(old) !== holder(pref) || old.book !== book)) {
    const balances = principalBalances(data);
    const open = data.ledger.some(r => r.transferMode === '借款' &&
      (r.account === name || r.toAccount === name) && balances.get(r.id) > 0);
    check(!open, '该账户有未结清的借款，暂不能变更持有人或所属账本。');
  }
  let base = null;
  if (body.base !== null) {
    record(body.base, ['date', 'time', 'amount']);
    const date = day(body.base.date, today);
    const { amount } = body.base;
    check(Number.isSafeInteger(amount), '请填写精确到分的基准余额。');
    // An older form resubmits only the date and amount when editing an alias.
    // Preserve an unchanged cutoff unless explicitly cleared with time: ''.
    const previous = data.accountBases?.find(b => b.name === name);
    const sameBase = previous?.date === date && previous.amount === amount;
    const time = 'time' in body.base ? body.base.time : (sameBase && previous.time) || '';
    check(typeof time === 'string' && (!time || minute.test(time)), '基准时间应为 HH:mm。');
    check(date < today || time <= now, '基准时间不能晚于当前北京时间。');
    base = { name, date, amount };
    if (time) base.time = time;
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

function tagEdit(data, body, id) {
  const { op } = body;
  check(['create', 'rename', 'move', 'delete'].includes(op), '请选择标签操作。');
  const fields = ['revision', 'op'];
  if (op === 'create') fields.push('name', 'parentId');
  else fields.push('id');
  if (op === 'rename') fields.push('name');
  if (op === 'move') fields.push('parentId');
  const patch = { ...body };
  if (op === 'create' || op === 'rename') {
    patch.name = text(body.name, 50);
    check(patch.name && !/\p{Cf}/u.test(patch.name), '请填写有效的标签名称。');
  }
  if (op === 'create' && body.parentId === undefined) patch.parentId = '';
  record(body, fields);
  return new TagTree(data).edit(data, patch, id);
}

function stableJson(value){
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(stableJson).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stableJson(value[k])).join(',')+'}';
}
export function claimSync(data){
  const desired=toClaimStore(buildClaims(data));
  const changes=[];
  const groups=[['counterparty',data.counterparties||[],desired.counterparties],
    ['claim',data.claimRecords||[],desired.claims],['claimLink',data.claimLinks||[],desired.links]];
  for(const [kind,current,wanted] of groups){
    const have=new Map(current.map(x=>[x.id,x]));
    for(const value of wanted){
      const before=have.get(value.id);
      if(!before||stableJson(before)!==stableJson(value))changes.push({kind,key:value.id,value});
      have.delete(value.id);
    }
    for(const id of have.keys())changes.push({kind,key:id,value:null});
  }
  if(!changes.length)return {changes:[],noop:true,result:{synced:true,changed:0,
    counts:{counterparties:desired.counterparties.length,claims:desired.claims.length,links:desired.links.length}}};
  return {changes,result:{synced:true,changed:changes.length}};
}
function bearerOf(row){
 if(row.kind!=='支出'||row.transferMode||row.transferId)return '';
 if(['公司','家庭','本人'].includes(row.bearer))return row.bearer;
 if(row.purpose===company)return '公司';
 if(row.purpose==='家庭共同开支'||row.book==='家庭共同开支')return '家庭';
 if(['个人日常支出',oldFun].includes(row.purpose)||row.book)return '本人';
 return '';
}
// One-time deterministic backfill: only adds bearer to expense rows, leaves
// every other field and all non-expense/transfer rows byte-for-byte unchanged.
export function bearerBackfill(data){
 const changes=[];
 for(const row of data.ledger){
  const bearer=bearerOf(row);
  if(bearer&&row.bearer!==bearer)changes.push({kind:'ledger',key:row.id,value:{...row,bearer}});
 }
 if(!changes.length)return {changes:[],noop:true,result:{backfilled:0}};
 return {changes,result:{backfilled:changes.length}};
}
export function plan(data, action, body, id, today, now = '23:59') {
  record(body);
  switch (action) {
    case 'preview':
    case 'manual': return manual(data, action, body, id, today, now);
    case 'review': return review(data, body, today, now);
    case 'category': return categoryEdit(data, body, id);
    case 'tag': return tagEdit(data, body, id);
    case 'tagging':
      record(body, ['revision', 'ids', 'tagIds']);
      return new TagTree(data).assign(data, body);
    case 'classify':
      record(body, ['revision', 'ids', 'categoryId']);
      return new CategoryTree(data).classify(data, body);
    case 'book':
      record(body, ['revision', 'ids', 'book']);
      return new CategoryTree(data).assignBook(data, body);
    case 'company': return assignCompany(data, body);
    case 'account': return editAccount(data, body, today, now);
    case 'import': return importRows(data, body, today, now);
    case 'rule': return ruleEdit(data, body, id, today, now);
    case 'claim':
      record(body, ['revision']);
      return claimSync(data);
    case 'bearer':
      record(body, ['revision']);
      return bearerBackfill(data);
    default: throw new Error('不支持的账本操作。');
  }
}
