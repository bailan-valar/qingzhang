import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';
import {CategoryTree} from '../domain/categories.mjs';

const today = '2026-12-24';
const individual = '个人日常支出';
const books = [
  {id: 'personal', name: '个人支出', purpose: individual},
  {id: 'family', name: '家庭共同开支', purpose: '家庭共同开支'},
];
const changesOf = (changes, kind) => changes.filter(c => c.kind === kind).map(c => c.value);

function pending(patch = {}) {
  return {
    id: 1001, row: 1, scope: 'live', status: '待审核', source: '招商银行信用卡导入', batch: 'CMBC-0001',
    date: '2026-12-20', time: '', kind: '支出', amount: 1234, party: '测试商户', product: '测试商品',
    state: '银行对账单', account: '招商银行信用卡(2255)', suggestion: '待核对', issues: ['请核对用途。'],
    posted: [], links: [], tradeHash: 'a'.repeat(64), ...patch,
  };
}

function fixture() {
  return {
    revision: 5, books, categories: [], ledger: [], imports: [pending()], batches: [],
    accountPrefs: [], accountBases: [], review: {notes: {}}, tags: [],
  };
}

function category(data, kind, parent, name) {
  return new CategoryTree(data).sibling(kind, parent, name).id;
}

function triage(data, body) {
  return plan(data, 'review', {revision: 5, ...body}, 'QZ-triage', today, '12:34');
}

test('live triage saves a draft without touching the ledger or the raw import evidence', () => {
  const data = fixture();
  const result = triage(data, {
    op: 'save', id: 1001, stage: '待确认', note: '待核对',
    draft: {type: '支出', purpose: individual, book: '个人支出', account: '招商银行信用卡(2255)',
      memo: '测试商户购物', party: '演示', categoryId: 'expense-category'},
  });
  assert.equal(result.changes.length, 1);
  const saved = changesOf(result.changes, 'import')[0];
  assert.equal(saved.status, '待审核');
  assert.equal(saved.amount, 1234);
  assert.equal(saved.rawAmount, undefined);
  assert.equal(saved.triage.stage, '待确认');
  assert.equal(saved.triage.draft.memo, '测试商户购物');
  assert.equal(saved.triage.updatedAt, '2026-12-24 12:34');
  assert.equal(data.ledger.length, 0);
});

test('live triage rejects unknown fields and non-live records', () => {
  const data = fixture();
  assert.throws(() => triage(data, {op: 'save', id: 1001, draft: {type: '支出', amount: '1'}}), /字段/);
  assert.throws(() => triage(data, {op: 'save', id: 9999, draft: {}}), /未找到/);
  data.imports.push(pending({id: 2001, scope: 'test'}));
  assert.throws(() => triage(data, {op: 'exclude', id: 2001, reason: '测试'}), /未找到/);
});

test('a pending import can be confirmed into the ledger with source and audit links', () => {
  const data = fixture();
  const categoryId = category(data, '支出', '', '吃');
  const result = plan(data, 'manual', {
    revision: 5, importId: 1001,
    entry: {类型: '支出', 日期: '2026-12-20', 金额: '12.34', 备注: '测试商户购物',
      商户: '测试商户', 账户: '招商银行信用卡(2255)', 支出用途: individual, 账本: '个人支出', 分类编号: categoryId},
  }, 'QZ-import-post-1', today, '12:34');
  const ledger = changesOf(result.changes, 'ledger')[0];
  const savedImport = changesOf(result.changes, 'import')[0];
  assert.equal(result.result.ledgerId, 'QZ-import-post-1');
  assert.equal(ledger.id, 'QZ-import-post-1');
  assert.equal(ledger.source, '招商银行信用卡导入');
  assert.equal(ledger.importId, 1001);
  assert.equal(ledger.importBatch, 'CMBC-0001');
  assert.equal(ledger.amount, 1234);
  assert.equal(ledger.date, '2026-12-20');
  assert.equal(ledger.time, '');
  assert.equal(savedImport.id, 1001);
  assert.equal(savedImport.status, '已入账');
  assert.deepEqual(savedImport.posted, ['QZ-import-post-1']);
  assert.equal(savedImport.triage.stage, '已入账');
  assert.equal(data.ledger.length, 0, 'planning is pure; caller commits the returned changes');
});

test('same-scope duplicate evidence links to a pending primary and receives the ledger link after posting', () => {
  const data = fixture();
  data.imports.push(pending({id: 1002, source: '支付宝导入', batch: 'ALI-0001'}));
  const mark = triage(data, {op: 'duplicate', id: 1002, primaryKind: 'import', primaryId: 1001, note: '同一笔'});
  const evidence = changesOf(mark.changes, 'import')[0];
  assert.equal(evidence.status, '重复佐证');
  assert.deepEqual(evidence.duplicateOf, {kind: 'import', id: 1001});
  assert.equal(evidence.resolution.primary.id, 1001);
  data.imports = [pending(), evidence];
  const categoryId = category(data, '支出', '', '吃');
  const post = plan(data, 'manual', {
    revision: 5, importId: 1001,
    entry: {类型: '支出', 日期: data.imports[0].date, 金额: '12.34', 备注: '测试商户购物',
      商户: '测试商户', 账户: '招商银行信用卡(2255)', 支出用途: individual, 账本: '个人支出', 分类编号: categoryId},
  }, 'QZ-import-post-2', today, '12:34');
  const updates = changesOf(post.changes, 'import');
  assert.equal(updates.length, 2);
  assert.deepEqual(updates.find(r => r.id === 1002).posted, ['QZ-import-post-2']);
  assert.equal(updates.find(r => r.id === 1002).status, '重复佐证');
});

test('duplicate evidence may also point to an equal-amount posted ledger entry; wrong amounts are rejected', () => {
  const data = fixture();
  data.ledger = [{id: 'old-expense', kind: '支出', amount: 1234, date: '2026-12-20', category: '吃'}];
  const marked = triage(data, {op: 'duplicate', id: 1001, primaryKind: 'ledger', primaryId: 'old-expense'});
  assert.equal(changesOf(marked.changes, 'import')[0].duplicateOf.kind, 'ledger');
  assert.throws(() => triage(data, {op: 'duplicate', id: 1001, primaryKind: 'ledger', primaryId: 'missing'}),
    /不存在/);
  assert.throws(() => triage(data, {op: 'duplicate', id: 1001, primaryKind: 'ledger', primaryId: 'old-expense', note: 'x'.repeat(501)}),
    /文字格式/);
  assert.throws(() => triage(data, {op: 'duplicate', id: 1001, primaryKind: 'ledger', primaryId: 'old-expense',
    primaryKind2: 'x'}), /字段/);
});

test('exclusion and restore keep the original import values and remove resolution links on restore', () => {
  const data = fixture();
  const excluded = changesOf(triage(data, {op: 'exclude', id: 1001, reason: '非收支资金往来', note: '信用卡还款'}).changes, 'import')[0];
  assert.equal(excluded.status, '已排除');
  assert.equal(excluded.resolution.reason, '非收支资金往来');
  assert.equal(excluded.amount, 1234);
  const restored = changesOf(triage({...data, imports: [excluded]}, {op: 'restore', id: 1001}).changes, 'import')[0];
  assert.equal(restored.status, '待审核');
  assert.equal('resolution' in restored, false);
  assert.equal('duplicateOf' in restored, false);
  assert.throws(() => triage(data, {op: 'restore', id: 1001}), /只有已排除/);
});

test('posting refuses likely duplicate ledger rows unless explicitly confirmed, and rejects unsupported transfers', () => {
  const data = fixture();
  const categoryId = category(data, '支出', '', '吃');
  data.ledger = [{id: 'old-expense', kind: '支出', amount: 1234, date: '2026-12-20', account: '招商银行信用卡(2255)',
    category: '吃', party: '测试商户', memo: '已有', net: 1234}];
  const entry = {类型: '支出', 日期: '2026-12-20', 金额: '12.34', 备注: '测试商户购物', 商户: '测试商户',
    账户: '招商银行信用卡(2255)', 支出用途: individual, 账本: '个人支出', 分类编号: categoryId};
  assert.throws(() => plan(data, 'manual', {revision: 5, importId: 1001, entry}, 'QZ-import-post-3', today, '12:34'),
    /可能与已入账流水 old-expense 重复/);
  const saved = plan(data, 'manual', {revision: 5, importId: 1001, entry, confirmDuplicate: true},
    'QZ-import-post-3', today, '12:34');
  assert.equal(changesOf(saved.changes, 'ledger').length, 1);
  const data2 = fixture();
  const prefs = [
    {name: '现金', book: '个人支出', ownerType: '本人', owner: ''},
    {name: '备用金', book: '个人支出', ownerType: '本人', owner: ''},
  ];
  data2.accountPrefs = prefs;
  assert.throws(() => plan(data2, 'manual', {revision: 5, importId: 1001, entry: {
    类型: '转账', 日期: '2026-12-20', 金额: '12.34', 备注: '测试', 转出账户: '现金', 转入账户: '备用金',
  }}, 'QZ-import-post-4', today, '12:34'), /账户转账|冲减 ai账户/);
});

test('an AI chat/cloud charge can be confirmed from import as an internal transfer to ai账户', () => {
  const data = fixture();
  data.accountPrefs = [
    {name: '花呗', book: '个人支出', ownerType: '本人', owner: ''},
    {name: 'ai账户', book: '个人支出', ownerType: '他人', owner: '陈总'},
  ];
  data.imports = [pending({id: 1004, source: '支付宝导入', batch: 'ALI-0001', account: '花呗',
    party: '杭州深度求索人工智能基础技术研究有限公司', amount: 100000, product: 'DeepSeek-API服务'})];
  const result = plan(data, 'manual', {revision: 5, importId: 1004, entry: {
    类型: '转账', 转账性质: '内部转账', 日期: '2026-12-20', 时间: '12:34', 金额: '1000.00',
    备注: 'DeepSeek API 服务，冲减 ai账户往来。', 商户: '杭州深度求索人工智能基础技术研究有限公司',
    转出账户: '花呗', 转入账户: 'ai账户',
  }}, 'QZ-import-ai-1', today, '12:34');
  const [row] = changesOf(result.changes, 'ledger');
  assert.equal(row.kind, '转账');
  assert.equal(row.transferMode, '内部转账');
  assert.equal(row.account, '花呗');
  assert.equal(row.toAccount, 'ai账户');
  assert.equal(row.amount, 100000);
  assert.equal(row.source, '支付宝导入');
  assert.equal(row.importId, 1004);
  assert.equal(changesOf(result.changes, 'import')[0].status, '已入账');
});

test('a refund confirmed from import links the original and updates its net amount', () => {
  const data = fixture();
  const original = {id: 'old-expense', kind: '支出', amount: 5000, net: 5000, outstanding: 0,
    date: '2026-12-01', category: '吃', purpose: individual, book: '个人支出', account: '招商银行信用卡(2255)'};
  data.ledger = [original];
  data.imports = [pending({id: 1003, kind: '收入', amount: 1000, party: '退款商户'})];
  const result = plan(data, 'manual', {revision: 5, importId: 1003, entry: {
    类型: '退款', 日期: '2026-12-20', 金额: '10.00', 备注: '退款', 账户: '招商银行信用卡(2255)', 原单: 'old-expense',
  }}, 'QZ-import-post-refund', today, '12:34');
  const [refund, revised] = changesOf(result.changes, 'ledger');
  assert.equal(refund.kind, '退款');
  assert.equal(refund.original, 'old-expense');
  assert.equal(refund.source, '招商银行信用卡导入');
  assert.equal(revised.id, 'old-expense');
  assert.equal(revised.net, 4000);
});

test('legacy test-zone review bodies still follow the old path', () => {
  const data = fixture();
  data.imports = [pending({id: 7, scope: 'test', source: '支付宝导入', batch: 'ALI-0001', row: 2,
    date: '2026-01-03', amount: 200, product: '测试'})];
  data.review = {notes: {7: {batch: 'ALI-0001', row: 2, date: '2026-01-03', amount: 200, stage: '初判', edit: null}}};
  const changed = plan(data, 'review', {changes: [{id: 7, status: '待查', note: '旧测试'}]}, 'QZ-review', today, '12:34');
  assert.equal(changesOf(changed.changes, 'note')[0].edit.status, '待查');
});
