import test from 'node:test';
import assert from 'node:assert/strict';
import {plan, importRuleSuggestions} from '../domain/logic.mjs';
import {CategoryTree} from '../domain/categories.mjs';
import {unpack} from '../domain/workspace.mjs';

const today = '2026-12-24';
const individual = '个人日常支出';
const books = [
  {id: 'personal', name: '个人支出', purpose: individual},
  {id: 'family', name: '家庭共同开支', purpose: '家庭共同开支'},
];

function fixture() {
  return {
    revision: 5, books, categories: [], ledger: [], imports: [], batches: [],
    accountPrefs: [], accountBases: [], review: {notes: {}}, tags: [], importRules: [],
  };
}

function category(data, name, parent = '') {
  return new CategoryTree(data).sibling('支出', parent, name).id;
}

function create(data, rule, id = 'rule-test') {
  return plan(data, 'rule', {revision: data.revision, op: 'create', rule}, id, today, '12:34');
}

function rule(data, patch = {}) {
  return {
    name: '停车', enabled: true, source: '支付宝导入', priority: 100, direction: '支出',
    partyMode: '', party: '', keywords: ['停车'], exclude: [], apply: 'fill',
    result: {type: '支出', categoryId: category(data, '出行')}, ...patch,
  };
}

function row(patch = {}) {
  return {
    id: 1001, scope: 'live', status: '待审核', source: '支付宝导入', kind: '支出',
    date: '2026-12-20', party: '某停车场管理公司', product: '停车缴费-支付宝', amount: 500,
    ...patch,
  };
}

test('rule create validates and stores a source-scoped keyword suggestion', () => {
  const data = fixture();
  const result = create(data, rule(data));
  assert.equal(result.result.id, 'rule-test');
  assert.equal(result.changes.length, 1);
  const [change] = result.changes;
  assert.equal(change.kind, 'rule');
  assert.equal(change.key, 'rule-test');
  assert.equal(change.value.id, 'rule-test');
  assert.equal(change.value.source, '支付宝导入');
  assert.deepEqual(change.value.keywords, ['停车']);
  assert.equal(change.value.result.type, '支出');
  assert.equal(change.value.result.categoryId, category(data, '出行'));
  assert.equal(change.value.createdAt, '2026-12-24 12:34');
  assert.equal(change.value.updatedAt, '2026-12-24 12:34');
  assert.equal(data.ledger.length, 0, 'planning is pure');
});

test('rule validation rejects unsafe or inconsistent conditions and results', () => {
  const data = fixture();
  assert.throws(() => create(data, rule(data, {keywords: []})), /至少填写/);
  assert.throws(() => create(data, rule(data, {party: '滴滴', partyMode: ''})), /匹配方式|交易对方/);
  assert.throws(() => create(data, rule(data, {partyMode: 'exact'})), /至少填写|交易对方/);
  assert.throws(() => create(data, rule(data, {source: '未支持的来源'})), /来源/);
  assert.throws(() => create(data, rule(data, {direction: '未知'})), /方向/);
  assert.throws(() => create(data, rule(data, {priority: 10000})), /优先级/);
  assert.throws(() => create(data, rule(data, {result: {categoryId: category(data, '出行')}})), /类型/);
  assert.throws(() => create(data, rule(data, {result: {type: '收入', categoryId: category(data, '出行')}})), /分类/);
  assert.throws(() => create(data, rule(data, {result: {type: '支出', book: '不存在的账本'}})), /账本/);
  assert.throws(() => create(data, rule(data, {result: {type: '收入', book: '个人支出'}})), /支出/);
  assert.throws(() => create(data, rule(data, {result: {type: '支出', company: '公司'}})), /公司代报销/);
  assert.throws(() => create(data, rule(data, {result: {}})), /至少设置/);
  assert.throws(() => create(data, rule(data, {result: {type: '支出', extra: 'x'}})), /字段/);
  assert.throws(() => create(data, rule(data, {name: 'x'.repeat(61)})), /文字/);
});

test('rule update, toggle and delete preserve audit fields and version-independent plan output', () => {
  const data = fixture();
  data.importRules = [create(data, rule(data)).changes[0].value];
  const updated = plan(data, 'rule', {revision: 5, op: 'update', id: 'rule-test', rule: rule(data, {
    name: '停车费', priority: 50, keywords: ['停车', '泊车'], apply: 'hint',
    result: {type: '支出', categoryId: category(data, '出行'), memo: '停车费'},
  })}, 'QZ-new-id', today, '12:35');
  assert.equal(updated.changes.length, 1);
  assert.equal(updated.changes[0].kind, 'rule');
  assert.equal(updated.changes[0].value.id, 'rule-test');
  assert.equal(updated.changes[0].value.name, '停车费');
  assert.equal(updated.changes[0].value.createdAt, '2026-12-24 12:34');
  assert.equal(updated.changes[0].value.updatedAt, '2026-12-24 12:35');
  assert.deepEqual(updated.changes[0].value.keywords, ['停车', '泊车']);

  const off = plan(data, 'rule', {revision: 5, op: 'toggle', id: 'rule-test'}, 'unused', today, '12:36');
  assert.equal(off.changes[0].value.enabled, false);
  assert.equal(off.changes[0].value.updatedAt, '2026-12-24 12:36');
  const removed = plan(data, 'rule', {revision: 5, op: 'delete', id: 'rule-test'}, 'unused', today, '12:37');
  assert.equal(removed.changes[0].kind, 'rule');
  assert.equal(removed.changes[0].value, null);
  assert.throws(() => plan(data, 'rule', {revision: 5, op: 'delete', id: 'missing'}, 'unused', today), /未找到/);
});

test('rule matching is source-specific, keyword-any and exclusion aware', () => {
  const data = fixture();
  const candidate = create(data, rule(data)).changes[0].value;
  assert.deepEqual(importRuleSuggestions([candidate], row()), {matched: ['rule-test'],
    draft: {type: '支出', categoryId: category(data, '出行')}, conflicts: {}});
  assert.equal(importRuleSuggestions([candidate], row({source: '微信导入'})).matched.length, 0);
  assert.equal(importRuleSuggestions([candidate], row({kind: '收入'})).matched.length, 0);
  assert.equal(importRuleSuggestions([candidate], row({party: '其他商户', product: '打车'})).matched.length, 0);
  assert.equal(importRuleSuggestions([candidate], row({party: '其他商户', product: '停车券'})).matched.length, 1);
  const excluded = {...candidate, exclude: ['停车券']};
  assert.equal(importRuleSuggestions([excluded], row({party: '其他商户', product: '停车券'})).matched.length, 0);
  const exact = {...candidate, partyMode: 'exact', party: '某停车场管理公司', keywords: []};
  assert.equal(importRuleSuggestions([exact], row()).matched.length, 1);
  assert.equal(importRuleSuggestions([exact], row({party: '另一停车场'})).matched.length, 0);
  const contains = {...exact, partyMode: 'contains', party: '停车'};
  assert.equal(importRuleSuggestions([contains], row({party: '停车服务'})).matched.length, 1);
  const hint = {...candidate, apply: 'hint'};
  const hintResult = importRuleSuggestions([hint], row());
  assert.deepEqual(hintResult.matched, ['rule-test']);
  assert.deepEqual(hintResult.draft, {});
});

test('source-specific rules outrank global rules and same-level disagreements are reported', () => {
  const data = fixture();
  const travel = category(data, '出行');
  const fun = category(data, '娱乐');
  const base = {name: '通用', enabled: true, source: '', priority: 999, direction: '支出',
    partyMode: '', party: '', keywords: ['滴滴'], exclude: [], apply: 'fill', result: {type: '支出', categoryId: fun}};
  const specific = {...base, id: 'specific', name: '支付宝滴滴', source: '支付宝导入', priority: 1, result: {type: '支出', categoryId: travel}};
  const global = {...base, id: 'global'};
  let got = importRuleSuggestions([global, specific], row({party: '滴滴出行', product: '网约车'}));
  assert.deepEqual(got.matched, ['specific', 'global']);
  assert.equal(got.draft.categoryId, travel, 'source-specific wins even with lower numeric priority');

  const higher = {...specific, id: 'higher', priority: 2, result: {type: '支出', categoryId: fun}};
  got = importRuleSuggestions([higher, specific], row({party: '滴滴出行', product: '网约车'}));
  assert.equal(got.draft.categoryId, fun);
  assert.deepEqual(got.conflicts, {});

  const other = {...specific, id: 'other', priority: 2, result: {type: '支出', categoryId: travel}};
  got = importRuleSuggestions([higher, other], row({party: '滴滴出行', product: '网约车'}));
  assert.equal(got.draft.categoryId, undefined);
  assert.equal(got.conflicts.categoryId.length, 2);
  assert.deepEqual(got.conflicts.categoryId.map(item => item.rules).sort(), [['higher'], ['other']].sort());
  assert.equal(got.draft.type, '支出', 'agreeing fields still fill while only the conflict stays blank');
});

test('workspace snapshot exposes private rule records as importRules', () => {
  const ready = unpack({
    revision: 2, touched: '2026-12-24T00:00:00Z', accountEmail: 'x@example.invalid',
    records: [['rule', 'abc', {id: 'abc', name: '示例'}]],
  });
  assert.deepEqual(ready.importRules, [{id: 'abc', name: '示例'}]);
  assert.equal(ready.ledger.length, 0);
});
