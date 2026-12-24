import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';
import {handler} from '../domain/workspace.mjs';

const today = '2026-01-02';
const tag = n => String(n).padStart(64, '0');
const row = (patch = {}) => ({
  row: 19, date: today, time: '09:37:13', kind: '支出', amount: 68800,
  party: '模拟商户', product: '模拟商品', state: '支付成功', account: '微信零钱',
  suggestion: '支出 · 吃 · 餐饮外卖', issues: ['核对商品用途。'], tradeHash: tag('a'), ...patch,
});
const fixture = () => ({
  revision: 5, books: [], categories: [], review: {notes: {}},
  ledger: [
    {id: 'bill1', kind: '支出', amount: 68800, date: today, party: '模拟商户', memo: '模拟'},
    {id: 'bill2', kind: '收入', amount: 5000, date: '2026-01-01', party: '模拟某人'},
    {id: 'bill3', kind: '支出', amount: 999, date: today, party: '模拟小店'},
  ],
  imports: [{id: 586, scope: 'live', date: '2025-12-01', time: '10:00:00', kind: '收入',
    amount: 100, status: '已入账', source: '微信导入', tradeHash: tag('b')},
  {id: 1, scope: 'test', date: '2025-12-01', time: '10:00:00', kind: '收入',
    amount: 100, status: '待审核', source: '微信导入', tradeHash: tag('9')}],
  batches: [
    {id: 'WX-0001', scope: 'live', source: '微信导入', ids: [586]},
    {id: 'WX-0001', scope: 'test', source: '微信导入', ids: [1]},
  ],
});
const request = rows => ({revision: 5, source: '微信导入', scope: 'live', rows});
const values = (changes, kind) => changes.filter(c => c.kind === kind).map(c => c.value);
const run = (data, rows) => plan(data, 'import', request(rows), 'QZ-import', today, '23:05');

test('wechat rows become one pending batch without touching the ledger', () => {
  const data = fixture();
  const before = JSON.stringify(data.ledger);
  const result = run(data, [row(), row({row: 20, tradeHash: tag('c'), kind: '收入', amount: 5000,
    date: '2026-01-01', party: '模拟某人'})]);
  assert.deepEqual(result.result, {batch: 'WX-0002', ids: [587, 588], added: 2, total: 2, duplicates: 0});
  assert.equal(result.changes.length, 3);
  assert.deepEqual(values(result.changes, 'batch'), [{
    id: 'WX-0002', date: '2026-01-02 23:05', added: 2, scope: 'live', total: 2,
    source: '微信导入', ids: [587, 588],
  }]);
  const [first, second] = values(result.changes, 'import');
  assert.equal(result.changes[1].key, 'live-587');
  assert.equal(first.batch, 'WX-0002');
  assert.equal(first.scope, 'live');
  assert.equal(first.source, '微信导入');
  assert.equal(first.status, '待审核');
  assert.deepEqual(first.posted, []);
  assert.deepEqual(first.links, []);
  assert.equal(first.row, 19);
  assert.equal(first.amount, 68800);
  assert.equal(first.time, '09:37:13');
  assert.match(first.issues.join(' '), /bill1/);
  assert.ok(first.issues.some(s => s.includes('同日同额')));
  assert.equal(second.id, 588);
  assert.ok(second.issues.some(s => s.includes('bill2')));
  assert.equal(JSON.stringify(data.ledger), before);
});

test('same trade fingerprint reuses the original pending id and never adds a second row', () => {
  const data = fixture();
  const existing = data.imports[0];
  const same = row({row: 30, tradeHash: existing.tradeHash, kind: '收入', amount: 100,
    date: '2025-12-01', time: '10:00:00'});
  const result = run(data, [same, row()]);
  assert.deepEqual(result.result, {batch: 'WX-0002', ids: [586, 587], added: 1, total: 2, duplicates: 1});
  assert.equal(values(result.changes, 'import').length, 1);
  const batch = values(result.changes, 'batch')[0];
  assert.deepEqual(batch.ids, [586, 587]);
  assert.equal(batch.added, 1);
  assert.equal(batch.total, 2);
});

test('same fingerprint inside one file is counted once and a conflicting row is rejected', () => {
  const data = fixture();
  const result = run(data, [row(), row({row: 20})]);
  assert.deepEqual(result.result.ids, [587, 587]);
  assert.equal(result.result.added, 1);
  assert.equal(result.result.duplicates, 1);
  assert.equal(values(result.changes, 'import').length, 1);
  assert.throws(() => run(data, [row(), row({row: 20, amount: 68900})]), /内容不符/);
  assert.throws(() => run(data, [row(), row({row: 20, tradeHash: tag('b'), kind: '收入', amount: 100,
    date: '2025-12-01', time: '10:00:01'})]), /内容不符/);
});

test('a near-day same-amount row is only flagged when the counterparty is similar', () => {
  const data = fixture();
  const similar = run(data, [row({row: 41, tradeHash: tag('d'), date: '2026-01-01', amount: 999,
    kind: '支出', party: '模拟小店'})]);
  const issue = values(similar.changes, 'import')[0].issues.join(' ');
  assert.match(issue, /bill3/);
  const other = run(data, [row({row: 42, tradeHash: tag('e'), date: '2026-01-01', amount: 999,
    kind: '支出', party: '完全不同的对方'})]);
  assert.equal(values(other.changes, 'import')[0].issues.some(s => s.includes('bill3')), false);
});

test('live and test scope ids are independent and duplicate hashes stay within their scope', () => {
  const data = fixture();
  const result = plan(data, 'import', {revision: 5, source: '微信导入', scope: 'test',
    rows: [row({tradeHash: tag('b')}), row({row: 20, tradeHash: tag('f')})]}, 'QZ-import', today, '23:05');
  assert.equal(result.result.batch, 'WX-0002');
  assert.deepEqual(result.result.ids, [2, 3]);
  assert.equal(result.result.added, 2);
  assert.equal(values(result.changes, 'batch')[0].scope, 'test');
  assert.ok(values(result.changes, 'import').every(r => r.scope === 'test' && r.batch === 'WX-0002'));
});

test('import rejects invalid shape, future dates, unmasked references and oversized lists', () => {
  const data = fixture();
  assert.throws(() => run(data, []), /1 至 2000/);
  const many = Array.from({length: 2001}, (_, i) => row({row: i + 1, tradeHash: tag(i)}));
  assert.throws(() => run(data, many), /1 至 2000/);
  assert.throws(() => run(data, [row({row: 0})]), /行号/);
  assert.throws(() => run(data, [row({date: '2026-01-03'})]), /日期/);
  assert.throws(() => run(data, [row({time: '9:37:13'})]), /时间/);
  assert.throws(() => run(data, [row({kind: '其他'})]), /方向/);
  assert.throws(() => run(data, [row({amount: -1})]), /金额/);
  assert.throws(() => run(data, [row({amount: 1.5})]), /金额/);
  assert.throws(() => run(data, [row({account: '13800138000'})]), /遮掩/);
  assert.throws(() => run(data, [row({party: '<script>'})]), /纯文本/);
  assert.throws(() => run(data, [row({tradeHash: 'bad'})]), /指纹/);
  assert.throws(() => run(data, [row({extra: 'x'})]), /字段/);
  assert.throws(() => run(data, [row(), row()]), /行号/);
  assert.throws(() => plan(data, 'import', {...request([row()]), source: '其他'}, 'QZ-i', today, '23:05'), /来源/);
});

test('workspace handler commits the import action atomically and returns its batch receipt', async () => {
  const calls = [];
  const rpc = async (operation, params) => {
    calls.push([operation, params]);
    if (operation === 'qz_workspace_read') {
      return Response.json({owner: 'owner', sessionId: 'session', revision: 5, records: []});
    }
    return Response.json({ok: true, revision: 6});
  };
  const live = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const response = await handler(rpc)(new Request('https://example.invalid/', {
    method: 'POST', headers: {Authorization: 'Bearer test', 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'import', payload: {...request([row({date: live})]), revision: 5}}),
  }));
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 6);
  assert.equal(saved.batch, 'WX-0001');
  assert.deepEqual(saved.ids, [1]);
  assert.equal(saved.added, 1);
  const commit = calls.find(([operation]) => operation === 'qz_workspace_commit');
  assert.equal(commit[1].p_action, 'import');
  assert.equal(commit[1].p_changes.length, 2);
  assert.equal(commit[1].p_changes[0].kind, 'batch');
  assert.equal(commit[1].p_changes[1].value.status, '待审核');
});

test('bank statement sources get their own batch prefixes and may omit unknown time', () => {
  const sources = [
    ['农业银行导入', 'ABC'],
    ['农业银行信用卡导入', 'ABCC'],
    ['招商银行导入', 'CMB'],
    ['招商银行信用卡导入', 'CMBC'],
  ];
  for (const [index, [source, prefix]] of sources.entries()) {
    const data = fixture();
    const result = plan(data, 'import', {
      revision: 5, source, scope: 'live',
      rows: [row({time: '', tradeHash: tag(index + 1)})],
    }, 'QZ-import', today, '23:05');
    assert.equal(result.result.batch, `${prefix}-0001`);
    assert.equal(result.result.added, 1);
    const saved = values(result.changes, 'import')[0];
    assert.equal(saved.source, source);
    assert.equal(saved.time, '');
    assert.equal(saved.status, '待审核');
  }
});

test('bank import warns when a different pending source has same date, amount and kind', () => {
  const data = fixture();
  data.imports.push({
    id: 600, scope: 'live', date: today, time: '09:37:13', kind: '支出', amount: 68800,
    status: '待审核', source: '支付宝导入', batch: 'ALI-0001', tradeHash: tag('8'),
  });
  const result = plan(data, 'import', {
    revision: 5, source: '农业银行导入', scope: 'live', rows: [row({time: ''})],
  }, 'QZ-import', today, '23:05');
  const issues = values(result.changes, 'import')[0].issues.join(' ');
  assert.match(issues, /待审核的其他来源记录 600/);
  assert.match(issues, /不同渠道重复导入/);
  assert.match(issues, /已入账流水 bill1/);
});

test('same-source pending rows do not trigger the cross-source warning', () => {
  const data = fixture();
  data.imports.push({
    id: 601, scope: 'live', date: today, time: '09:37:13', kind: '支出', amount: 68800,
    status: '待审核', source: '支付宝导入', batch: 'ALI-0001', tradeHash: tag('7'),
  });
  const result = plan(data, 'import', {
    revision: 5, source: '支付宝导入', scope: 'live', rows: [row({time: '', tradeHash: tag('a')})],
  }, 'QZ-import', today, '23:05');
  const issues = values(result.changes, 'import')[0].issues.join(' ');
  assert.doesNotMatch(issues, /待审核的其他来源记录/);
});
